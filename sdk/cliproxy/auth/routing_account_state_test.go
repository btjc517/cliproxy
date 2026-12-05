package auth

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	cliproxyexecutor "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/executor"
)

func claudeHeaders(pairs ...string) http.Header {
	headers := http.Header{}
	for i := 0; i+1 < len(pairs); i += 2 {
		headers.Set("Anthropic-Ratelimit-Unified-"+pairs[i], pairs[i+1])
	}
	return headers
}

// One response that leaves a window out proves nothing: a refusal may carry
// a single window. A spent week must survive it, or an early refill has no
// old reading to be told from.
func TestOneResponseWithoutAWindowDoesNotDropIt(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	reset := unixText(routerTestNow.Add(48 * time.Hour))
	both := claudeHeaders("5h-Utilization", "0.4", "5h-Reset", unixText(routerTestNow.Add(time.Hour)), "7d-Utilization", "1", "7d-Reset", reset, "7d_oi-Utilization", "0.3", "7d_oi-Reset", reset)
	state.observeResult(Result{AuthID: "a", Provider: "claude", Model: "claude-fable-5-2", Success: true}, both, routerTestNow)

	shortOnly := claudeHeaders("5h-Utilization", "0.5", "5h-Reset", unixText(routerTestNow.Add(time.Hour)))
	state.observeResult(Result{AuthID: "a", Provider: "claude", Model: "claude-opus-5-5", Success: true}, shortOnly, routerTestNow.Add(2*time.Minute))
	account := state.account("a")
	if account.Meters["7d"] == nil || account.Meters["7d"].Utilization != 1 || len(account.History["7d"]) == 0 {
		t.Fatalf("the spent week must stay with its history: %+v", account.Meters["7d"])
	}
	if account.Meters["5h"] == nil || account.Meters["7d_oi"] == nil {
		t.Fatalf("meters = %+v, want all three", account.Meters)
	}

	// Even a day of responses without it leaves a window whose reset is ahead.
	state.observeResult(Result{AuthID: "a", Provider: "claude", Model: "claude-opus-5-5", Success: true}, shortOnly, routerTestNow.Add(30*time.Hour))
	if state.account("a").Meters["7d"] == nil {
		t.Fatalf("a window whose reset is still ahead must never be dropped")
	}

	// Once it has ended and a day of readings has gone by without it, it is gone.
	state.observeResult(Result{AuthID: "a", Provider: "claude", Model: "claude-opus-5-5", Success: true}, shortOnly, routerTestNow.Add(49*time.Hour))
	if state.account("a").Meters["7d"] != nil {
		t.Fatalf("a window that ended and went unreported for a day should be gone")
	}
}

// An account read only by the usage probe, and readings stored before the
// limit was lifted, lose the window once the week's reading is a day newer.
func TestStaleSharedWindowIsDroppedByTheProbeAndOnLoad(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	setMeter(state, "a", "claude", Meter{Name: "5h", Utilization: 0.5, ResetAt: routerTestNow.Add(-30 * 24 * time.Hour), ObservedAt: routerTestNow.Add(-31 * 24 * time.Hour)})
	setMeter(state, "a", "claude", Meter{Name: "7d", Utilization: 0.5, ResetAt: routerTestNow.Add(24 * time.Hour), ObservedAt: routerTestNow.Add(-time.Hour)})
	state.ObserveMeters("a", "claude", map[string]*Meter{"7d": {Name: "7d", Utilization: 0.6, ResetAt: routerTestNow.Add(24 * time.Hour), Window: weeklyQuotaWindow}}, routerTestNow)
	if account := state.account("a"); account.Meters["5h"] != nil || account.Meters["7d"] == nil {
		t.Fatalf("meters = %+v, want only the week", account.Meters)
	}

	// A 5-hour window read alongside the week stays.
	setMeter(state, "b", "claude", Meter{Name: "5h", Utilization: 0.5, ResetAt: routerTestNow.Add(time.Hour), ObservedAt: routerTestNow.Add(-2 * time.Hour)})
	setMeter(state, "b", "claude", Meter{Name: "7d", Utilization: 0.5, ResetAt: routerTestNow.Add(24 * time.Hour), ObservedAt: routerTestNow.Add(-time.Hour)})
	state.ObserveMeters("b", "claude", map[string]*Meter{"7d": {Name: "7d", Utilization: 0.6, ResetAt: routerTestNow.Add(24 * time.Hour), Window: weeklyQuotaWindow}}, routerTestNow)
	if state.account("b").Meters["5h"] == nil {
		t.Fatalf("a 5-hour window read two hours ago must stay")
	}
}

// Codex calls its first window "primary" whatever its length. Once that
// window is the week, everything must call it the week.
func TestCodexPrimaryWindowIsNamedByItsLength(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	seat := routerTestAuth("a", "codex", "seat@example.com")
	month := routerTestAuth("b", "codex", "month@example.com")
	setMeter(state, seat.ID, "codex", Meter{Name: "primary", Utilization: 0.1, Window: 7 * 24 * time.Hour, ResetAt: routerTestNow.Add(72 * time.Hour)})
	setMeter(state, month.ID, "codex", Meter{Name: "primary", Utilization: 0, Window: 30 * 24 * time.Hour, ResetAt: routerTestNow.Add(72 * time.Hour)})
	state.ObserveResets(seat.ID, "codex", &ResetStatus{ObservedAt: routerTestNow, Grants: []ResetGrant{{
		ID: "credit", Total: 1, Left: 1, Clears: []string{"primary", "secondary"}, UsableNow: true,
	}}})

	view := state.Dashboard([]*Auth{seat, month}, routerTestNow)
	meter := view.Accounts[seat.ID].Meters[0]
	if meter.Role != "week" || meter.Title != "week" || !meter.Long {
		t.Fatalf("a 7-day primary window is the week: %+v", meter)
	}
	if got := view.Accounts[month.ID].Meters[0]; got.Role != "week" || got.Title != "month" {
		t.Fatalf("a 30-day primary window is the month: %+v", got)
	}
	grant := view.Accounts[seat.ID].Resets[0]
	if grant.Kind != "full" || len(grant.ClearsTitles) != 1 || grant.ClearsTitles[0] != "week" {
		t.Fatalf("the reset clears the week only: kind %q clears %v", grant.Kind, grant.ClearsTitles)
	}
	if grant.Advice.Reason != "Keep for when this account hits its weekly limit" {
		t.Fatalf("advice = %q", grant.Advice.Reason)
	}
	left := view.Accounts[seat.ID].State.Lanes[0].Left
	if left == nil || *left != 0.9 {
		t.Fatalf("lane left = %v, want 0.9 from the weekly primary window", left)
	}
}

// The state is the one answer every screen reads. It must say what the
// router does: an account is usable for a kind of work exactly when the
// scorer would place a new session of that kind on it.
func TestAccountStateAgreesWithTheRouter(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	state.SetScorer("live", ScorerConfig{})
	week := routerTestNow.Add(72 * time.Hour)
	meters := func(id string, shared, fable float64) {
		setMeter(state, id, "claude", Meter{Name: "7d", Utilization: shared, ResetAt: week, Models: []string{"claude-opus-5-5", "claude-fable-5-2"}})
		setMeter(state, id, "claude", Meter{Name: "7d_oi", Utilization: fable, ResetAt: week, Models: []string{"claude-fable-5-1", "claude-fable-5-2"}})
	}
	ready := routerTestAuth("a-ready", "claude", "ready@example.com")
	meters(ready.ID, 0.4, 0.5)
	fableOut := routerTestAuth("b-fable-out", "claude", "fableout@example.com")
	meters(fableOut.ID, 0.3, 1)
	weekOut := routerTestAuth("c-week-out", "claude", "weekout@example.com")
	meters(weekOut.ID, 1, 0.2)
	refused := routerTestAuth("d-refused", "claude", "refused@example.com")
	meters(refused.ID, 0, 0)
	state.accounts[refused.ID].Health = AccountHealth{LastFailureAt: routerTestNow.Add(-time.Minute), LastFailureStatus: http.StatusForbidden, LastFailureCode: "oauth_not_allowed_for_organization"}
	signIn := routerTestAuth("e-sign-in", "claude", "signin@example.com")
	meters(signIn.ID, 0.1, 0.1)
	signIn.Status, signIn.StatusMessage, signIn.Unavailable = StatusError, "invalid grant (retrying)", true
	off := routerTestAuth("f-off", "claude", "off@example.com")
	meters(off.ID, 0.1, 0.1)
	off.Disabled = true
	reserve := routerTestAuth("g-reserve", "claude", "reserve@example.com")
	meters(reserve.ID, 0.2, 0.2)
	reserve.Attributes = map[string]string{"priority": "-1"}
	cooling := routerTestAuth("h-cooling", "claude", "cooling@example.com")
	meters(cooling.ID, 1, 1)
	cooling.Unavailable, cooling.NextRetryAfter = true, routerTestNow.Add(48*time.Hour)
	cooling.Quota = QuotaState{Exceeded: true, NextRecoverAt: routerTestNow.Add(48 * time.Hour)}
	auths := []*Auth{ready, fableOut, weekOut, refused, signIn, off, reserve, cooling}

	view := state.Dashboard(auths, routerTestNow)
	wantCode := map[string]string{
		ready.ID: AccountStateReady, fableOut.ID: AccountStateReady, weekOut.ID: AccountStateUsedUp, refused.ID: AccountStateRefused,
		signIn.ID: AccountStateSignIn, off.ID: AccountStateOff, reserve.ID: AccountStateReserve, cooling.ID: AccountStateUsedUp,
	}
	for id, want := range wantCode {
		if got := view.Accounts[id].State; got.Code != want {
			t.Errorf("%s: code %q (%s), want %q", id, got.Code, got.Text, want)
		}
	}
	if got := view.Accounts[weekOut.ID].State; got.Text != "Week used up" || !got.Until.Equal(week) || got.Usable {
		t.Errorf("week out = %+v", got)
	}
	if got := view.Accounts[fableOut.ID].State; !got.Usable || got.Lanes[0].Usable || got.Lanes[0].Reason != "Fable week used up" || !got.Lanes[1].Usable {
		t.Errorf("an account out of Fable still serves other models: %+v", got)
	}
	if got := view.Accounts[refused.ID].State; got.Usable || got.Detail != "oauth_not_allowed_for_organization" {
		t.Errorf("refused = %+v", got)
	}
	if got := view.Accounts[reserve.ID].State; !got.Usable || !got.Lanes[0].Standby || !got.Lanes[1].Standby {
		t.Errorf("reserve = %+v", got)
	}

	if len(view.Lanes) != 2 || view.Lanes[0].Key != LaneFable || view.Lanes[1].Key != LaneOther {
		t.Fatalf("lanes = %+v", view.Lanes)
	}
	if view.Lanes[0].Model != "claude-fable-5-2" {
		t.Errorf("the Fable lane is judged with the newest Fable model, got %q", view.Lanes[0].Model)
	}
	// Fable: ready and reserve. Other models: those two and the account out of Fable.
	if view.Lanes[0].Usable != 2 || view.Lanes[1].Usable != 3 || view.Lanes[0].Total != len(auths) {
		t.Errorf("lane counts = %+v", view.Lanes)
	}
	if view.Lanes[0].Next != ready.ID {
		t.Errorf("the next Fable session goes to the account with Fable left, got %q", view.Lanes[0].Next)
	}

	for index, lane := range view.Lanes {
		ranking := view.Rankings[index]
		if ranking.Lane != lane.Key {
			t.Fatalf("ranking %d is for %q, want %q", index, ranking.Lane, lane.Key)
		}
		placed := map[string]bool{}
		for _, candidate := range ranking.Candidates {
			placed[candidate.AuthID] = !candidate.Excluded
		}
		for _, auth := range auths {
			laneState := view.Accounts[auth.ID].State.Lanes[index]
			if want := laneState.Usable && !laneState.Standby; placed[auth.ID] != want {
				t.Errorf("%s lane %s: the router places sessions here = %v, the state says %v (%+v)", auth.ID, lane.Key, placed[auth.ID], want, laneState)
			}
		}
	}
}

// With every higher tier held, the reserve account is the one in use.
func TestReserveAccountIsNotStandbyWhenItIsAllThatIsLeft(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	state.SetScorer("live", ScorerConfig{})
	week := routerTestNow.Add(72 * time.Hour)
	out := routerTestAuth("a-out", "codex", "out@example.com")
	setMeter(state, out.ID, "codex", Meter{Name: "primary", Utilization: 1, Window: 7 * 24 * time.Hour, ResetAt: week})
	out.Unavailable, out.NextRetryAfter = true, week
	out.Quota = QuotaState{Exceeded: true, NextRecoverAt: week}
	reserve := routerTestAuth("b-reserve", "codex", "reserve@example.com")
	reserve.Attributes = map[string]string{"priority": "-1"}
	setMeter(state, reserve.ID, "codex", Meter{Name: "primary", Utilization: 0.2, Window: 7 * 24 * time.Hour, ResetAt: week})
	auths := []*Auth{out, reserve}

	view := state.Dashboard(auths, routerTestNow)
	if got := view.Accounts[reserve.ID].State; got.Code != AccountStateReady || got.Lanes[0].Standby {
		t.Fatalf("reserve = %+v, want it in use", got)
	}
	if view.Lanes[0].Key != LaneAll || view.Lanes[0].Usable != 1 || view.Lanes[0].Next != reserve.ID {
		t.Fatalf("lanes = %+v", view.Lanes)
	}
	selector := NewScoredSelector(ScorerConfig{}, state)
	selector.nowFunc = func() time.Time { return routerTestNow }
	picked, errPick := selector.Pick(context.Background(), "codex", "", cliproxyexecutor.Options{}, auths)
	if errPick != nil || picked.ID != reserve.ID {
		t.Fatalf("the router picks %s (%v), want the reserve", picked.ID, errPick)
	}
}

// A higher-tier account that reads as used up but that the provider has not
// refused yet is still where the router sends the next session, so the
// reserve below it must not read as in use.
func TestReserveWaitsWhileTheTierAboveIsStillTried(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	state.SetScorer("live", ScorerConfig{})
	week := routerTestNow.Add(72 * time.Hour)
	full := routerTestAuth("a-full", "codex", "full@example.com")
	setMeter(state, full.ID, "codex", Meter{Name: "primary", Utilization: 1, Window: 7 * 24 * time.Hour, ResetAt: week})
	reserve := routerTestAuth("b-reserve", "codex", "reserve@example.com")
	reserve.Attributes = map[string]string{"priority": "-1"}
	setMeter(state, reserve.ID, "codex", Meter{Name: "primary", Utilization: 0.2, Window: 7 * 24 * time.Hour, ResetAt: week})
	auths := []*Auth{full, reserve}

	view := state.Dashboard(auths, routerTestNow)
	if got := view.Accounts[reserve.ID].State; got.Code != AccountStateReserve || !got.Lanes[0].Standby {
		t.Fatalf("reserve = %+v, want it waiting in reserve", got)
	}
	if got := view.Accounts[full.ID].State; got.Code != AccountStateUsedUp || got.Usable {
		t.Fatalf("full = %+v, want week used up", got)
	}
	for _, candidate := range view.Rankings[0].Candidates {
		if !candidate.Excluded {
			t.Fatalf("the ranking places sessions on %s, the state on none", candidate.AuthID)
		}
	}
	selector := NewScoredSelector(ScorerConfig{}, state)
	selector.nowFunc = func() time.Time { return routerTestNow }
	picked, errPick := selector.Pick(context.Background(), "codex", "", cliproxyexecutor.Options{}, auths)
	if errPick != nil || picked.ID != full.ID {
		t.Fatalf("the router picks %s (%v), want the higher tier", picked.ID, errPick)
	}
}

// Fable work moves to a lower tier as soon as the tier above is out of
// Fable, without waiting for a refusal. The state and the ranking say so.
func TestFableWorkMovesToTheReserveWhenTheTierAboveIsOutOfFable(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	state.SetScorer("live", ScorerConfig{})
	week := routerTestNow.Add(72 * time.Hour)
	meters := func(id string, shared, fable float64) {
		setMeter(state, id, "claude", Meter{Name: "7d", Utilization: shared, ResetAt: week, Models: []string{"claude-opus-5-5", "claude-fable-5-2"}})
		setMeter(state, id, "claude", Meter{Name: "7d_oi", Utilization: fable, ResetAt: week, Models: []string{"claude-fable-5-2"}})
	}
	top := routerTestAuth("a-top", "claude", "top@example.com")
	meters(top.ID, 0.2, 1)
	reserve := routerTestAuth("b-reserve", "claude", "reserve@example.com")
	reserve.Attributes = map[string]string{"priority": "-1"}
	meters(reserve.ID, 0.2, 0.2)

	auths := []*Auth{top, reserve}
	view := state.Dashboard(auths, routerTestNow)
	// The picker itself moves, with or without sessions pinned to accounts.
	selector := NewScoredSelector(ScorerConfig{}, state)
	selector.nowFunc = func() time.Time { return routerTestNow }
	for model, want := range map[string]string{"claude-fable-5-2": reserve.ID, "claude-opus-5-5": top.ID} {
		picked, errPick := selector.Pick(context.Background(), "claude", model, cliproxyexecutor.Options{}, auths)
		if errPick != nil || picked.ID != want {
			t.Fatalf("%s goes to %s (%v), want %s", model, picked.ID, errPick, want)
		}
	}
	got := view.Accounts[reserve.ID].State
	if !got.Lanes[0].Usable || got.Lanes[0].Standby {
		t.Fatalf("the reserve takes Fable work now: %+v", got.Lanes[0])
	}
	if !got.Lanes[1].Usable || !got.Lanes[1].Standby {
		t.Fatalf("the reserve still waits for other models: %+v", got.Lanes[1])
	}
	if view.Lanes[0].Next != reserve.ID {
		t.Fatalf("the next Fable session goes to %q, want the reserve", view.Lanes[0].Next)
	}
	for _, candidate := range view.Rankings[0].Candidates {
		if candidate.AuthID == top.ID && (!candidate.Excluded || !strings.Contains(candidate.Summary, "used up")) {
			t.Fatalf("the account out of Fable should say so: %+v", candidate)
		}
	}
}

// With sessions not pinned to accounts, the manager must hand the scored
// selector every tier: it picks the tier itself, and a tier removed before it
// runs is one it can never move Fable work to.
func TestManagerHandsTheScoredSelectorEveryTier(t *testing.T) {
	manager := NewManager(nil, nil, nil)
	top := routerTestAuth("a-top", "claude", "top@example.com")
	reserve := routerTestAuth("b-reserve", "claude", "reserve@example.com")
	reserve.Attributes = map[string]string{"priority": "-1"}
	auths := []*Auth{top, reserve}

	scored := NewScoredSelector(ScorerConfig{}, newTestRoutingState(routerTestNow))
	_, forScored, errScored := manager.availableAuthsForSelector(scored, auths, "claude", "claude-fable-5-2", routerTestNow)
	if errScored != nil || len(forScored) != 2 {
		t.Fatalf("the scored selector gets %d accounts (%v), want both tiers", len(forScored), errScored)
	}
	_, forRoundRobin, errRoundRobin := manager.availableAuthsForSelector(&RoundRobinSelector{}, auths, "claude", "claude-fable-5-2", routerTestNow)
	if errRoundRobin != nil || len(forRoundRobin) != 1 || forRoundRobin[0].ID != top.ID {
		t.Fatalf("round robin gets %d accounts (%v), want the top tier only", len(forRoundRobin), errRoundRobin)
	}
}

// No router holds back the last of a week. An account at 98.5% that the
// provider has not refused still takes work under every router, and the state
// must say so. A week the provider refuses, or reads as full, is used up.
func TestNearlyFullWeekIsUsableUnderEveryRouter(t *testing.T) {
	week := routerTestNow.Add(72 * time.Hour)
	for _, mode := range []string{"live", "shadow", "off"} {
		state := newTestRoutingState(routerTestNow)
		state.SetScorer(mode, ScorerConfig{})
		nearly := routerTestAuth("a-nearly", "codex", "nearly@example.com")
		setMeter(state, nearly.ID, "codex", Meter{Name: "primary", Utilization: 0.985, Window: 7 * 24 * time.Hour, ResetAt: week})
		refused := routerTestAuth("b-refused", "codex", "refused@example.com")
		setMeter(state, refused.ID, "codex", Meter{Name: "primary", Utilization: 0.985, Status: "rejected", Window: 7 * 24 * time.Hour, ResetAt: week})
		full := routerTestAuth("c-full", "codex", "full@example.com")
		setMeter(state, full.ID, "codex", Meter{Name: "primary", Utilization: 1, Window: 7 * 24 * time.Hour, ResetAt: week})

		view := state.Dashboard([]*Auth{nearly, refused, full}, routerTestNow)
		if got := view.Accounts[nearly.ID].State; !got.Usable || got.Code != AccountStateReady {
			t.Errorf("%s: a week at 98.5%% the provider still serves must read as ready: %+v", mode, got)
		}
		for _, out := range []*Auth{refused, full} {
			if got := view.Accounts[out.ID].State; got.Usable || got.Code != AccountStateUsedUp {
				t.Errorf("%s: %s is used up under every router: %+v", mode, out.ID, got)
			}
		}
	}
}

// The router holds a credential per model. One model failing must not close
// the account for the models it still serves.
func TestOneModelFailingLeavesTheOthersUsable(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	week := routerTestNow.Add(72 * time.Hour)
	setMeter(state, "a", "claude", Meter{Name: "7d", Utilization: 0.2, ResetAt: week, Models: []string{"claude-sonnet-5-5", "claude-fable-5-2"}})
	setMeter(state, "a", "claude", Meter{Name: "7d_oi", Utilization: 0.2, ResetAt: week, Models: []string{"claude-fable-5-2"}})
	state.accounts["a"].Facts = AccountFacts{LastModel: "claude-sonnet-5-5", ObservedAt: routerTestNow.Add(-time.Minute)}
	auth := routerTestAuth("a", "claude", "one@example.com")
	auth.Status, auth.StatusMessage = StatusError, "overloaded"
	auth.ModelStates = map[string]*ModelState{"claude-fable-5-2": {Status: StatusError, Unavailable: true, NextRetryAfter: routerTestNow.Add(10 * time.Minute)}}

	got := state.Dashboard([]*Auth{auth}, routerTestNow).Accounts[auth.ID].State
	if got.Code != AccountStateReady || !got.Usable {
		t.Fatalf("state = %+v, want ready for the model that works", got)
	}
	if got.Lanes[0].Usable || got.Lanes[0].Reason != "Resting" || !got.Lanes[1].Usable {
		t.Fatalf("lanes = %+v, want Fable resting and other models usable", got.Lanes)
	}

	// An error that holds nothing leaves the account in use, as the router does.
	auth.ModelStates = nil
	if got = state.Dashboard([]*Auth{auth}, routerTestNow).Accounts[auth.ID].State; got.Code != AccountStateReady || !got.Lanes[0].Usable {
		t.Fatalf("state = %+v, want ready once nothing is held", got)
	}
}

// An account out of everything is back when its first kind of work opens. The
// account says that time, and each kind of work says its own.
func TestUsedUpAccountIsBackWhenItsFirstLaneOpens(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	friday, sunday := routerTestNow.Add(24*time.Hour), routerTestNow.Add(72*time.Hour)
	setMeter(state, "a", "claude", Meter{Name: "7d", Utilization: 1, ResetAt: friday, Models: []string{"claude-opus-5-5", "claude-fable-5-2"}})
	setMeter(state, "a", "claude", Meter{Name: "7d_oi", Utilization: 1, ResetAt: sunday, Models: []string{"claude-fable-5-2"}})
	auth := routerTestAuth("a", "claude", "one@example.com")

	got := state.Dashboard([]*Auth{auth}, routerTestNow).Accounts[auth.ID].State
	if got.Code != AccountStateUsedUp || got.Text != "Week used up" || !got.Until.Equal(friday) {
		t.Fatalf("state = %+v, want week used up until the week resets", got)
	}
	if fable := got.Lanes[0]; fable.Reason != "Fable week used up" || !fable.Until.Equal(sunday) {
		t.Fatalf("Fable = %+v, want out until the Fable week resets", fable)
	}
	if other := got.Lanes[1]; other.Reason != "Week used up" || !other.Until.Equal(friday) {
		t.Fatalf("other models = %+v, want out until the week resets", other)
	}
}

// Each limit says for itself whether the router counts it as used up, so a
// spent 5-hour window is never shown as a spent week.
func TestEachMeterSaysWhetherItIsSpent(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	setMeter(state, "a", "claude", Meter{Name: "5h", Utilization: 1, ResetAt: routerTestNow.Add(time.Hour)})
	setMeter(state, "a", "claude", Meter{Name: "7d", Utilization: 0.2, ResetAt: routerTestNow.Add(96 * time.Hour)})
	auth := routerTestAuth("a", "claude", "one@example.com")

	view := state.Dashboard([]*Auth{auth}, routerTestNow).Accounts[auth.ID]
	for _, meter := range view.Meters {
		if want := meter.Name == "5h"; meter.Spent != want {
			t.Fatalf("%s spent = %v, want %v", meter.Name, meter.Spent, want)
		}
	}
	if text := view.State.Text; view.State.Code != AccountStateUsedUp || !strings.Contains(text, "used up") || strings.Contains(strings.ToLower(text), "week") {
		t.Fatalf("state = %+v, want the 5-hour window named as used up", view.State)
	}
}

// An access token that expired without a refresh needs a sign-in, whatever
// message the credential carries. After a restart it carries none.
func TestExpiredAccessTokenReadsAsSignInBlocked(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	expired := routerTestAuth("a-expired", "claude", "expired@example.com")
	expired.Metadata["access_token"] = "not-a-jwt"
	expired.Metadata["expired"] = routerTestNow.Add(-time.Hour).Format(time.RFC3339)
	expired.Status, expired.Unavailable = StatusError, true
	if _, ok := expired.AccessTokenExpirationTime(); !ok {
		t.Fatalf("the test credential must carry an expiry")
	}
	fresh := routerTestAuth("b-fresh", "claude", "fresh@example.com")
	fresh.Metadata["access_token"] = "not-a-jwt"
	fresh.Metadata["expired"] = routerTestNow.Add(time.Hour).Format(time.RFC3339)

	view := state.Dashboard([]*Auth{expired, fresh}, routerTestNow)
	if got := view.Accounts[expired.ID].State; got.Code != AccountStateSignIn || got.Usable || got.Detail == "" {
		t.Fatalf("expired = %+v, want sign-in blocked with a reason", got)
	}
	if got := view.Accounts[fresh.ID].State; got.Code != AccountStateReady || !got.Usable {
		t.Fatalf("fresh = %+v, want ready", got)
	}
}

// A cancelled plan is not an error. Once the provider says the subscription
// is over and turns the sign-in away for that reason, the account reads as
// having no plan, and it stays out of use past the usual six hours.
func TestCancelledPlanReadsAsNoPlanNotAsAnError(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	state.SetScorer("live", ScorerConfig{})
	week := routerTestNow.Add(72 * time.Hour)
	refusedAt := func(ago time.Duration, code string) AccountHealth {
		at := routerTestNow.Add(-ago)
		return AccountHealth{LastFailureAt: at, LastSuccessAt: at.Add(-time.Hour), LastFailureStatus: http.StatusForbidden, LastFailureCode: code}
	}
	const noSubscription = "oauth_not_allowed_for_organization"
	var auths []*Auth
	want := map[string]string{}
	add := func(id, status string, health AccountHealth, code string) {
		auth := routerTestAuth(id, "claude", id+"@example.com")
		setMeter(state, id, "claude", Meter{Name: "7d", Utilization: 0.1, ResetAt: week})
		state.accounts[id].Health = health
		if status != "" {
			state.accounts[id].Plan = &PlanFacts{StartedAt: routerTestNow.Add(-40 * 24 * time.Hour), Status: status, ObservedAt: routerTestNow.Add(-time.Hour)}
		}
		auths = append(auths, auth)
		want[id] = code
	}
	// Turned away ten hours ago for having no subscription: out, and not an error.
	add("a-cancelled", "canceled", refusedAt(10*time.Hour, noSubscription), AccountStateNoPlan)
	// Cancelled, but still inside the time already paid for: it answers.
	add("b-paid-up", "canceled", AccountHealth{LastSuccessAt: routerTestNow.Add(-time.Minute)}, AccountStateReady)
	// Bought again: the old refusal no longer counts.
	add("c-rebought", "active", refusedAt(10*time.Hour, noSubscription), AccountStateReady)
	// A fresh refusal with an active plan is a real problem.
	add("d-refused", "active", refusedAt(time.Minute, noSubscription), AccountStateRefused)
	// Cancelled and paid up, refused for something else: a real problem while
	// it is fresh, and tried again after the usual six hours, never stuck.
	add("e-other-fresh", "canceled", refusedAt(time.Minute, "permission_error"), AccountStateRefused)
	add("f-other-old", "canceled", refusedAt(10*time.Hour, "permission_error"), AccountStateReady)
	// One request is tried again each day, in case the provider's word is wrong.
	add("g-retry", "canceled", refusedAt(25*time.Hour, noSubscription), AccountStateReady)
	// No plan facts at all, as for Codex: only the usual six hours apply.
	add("h-no-facts", "", refusedAt(10*time.Hour, noSubscription), AccountStateReady)

	view := state.Dashboard(auths, routerTestNow)
	got := view.Accounts["a-cancelled"].State
	if got.Text != "Plan cancelled" || got.Usable || !strings.Contains(got.Detail, "canceled") {
		t.Fatalf("cancelled = %+v, want no plan", got)
	}
	skipped := map[string]bool{}
	for _, candidate := range view.Rankings[0].Candidates {
		skipped[candidate.AuthID] = candidate.Excluded
	}
	for id, code := range want {
		if got := view.Accounts[id].State.Code; got != code {
			t.Errorf("%s: code %q, want %q", id, got, code)
		}
		if wantSkipped := code != AccountStateReady; skipped[id] != wantSkipped {
			t.Errorf("%s: the router skips it = %v, want %v", id, skipped[id], wantSkipped)
		}
	}
	if !state.PlanInDoubt("a-cancelled", routerTestNow) || !state.PlanInDoubt("d-refused", routerTestNow) || state.PlanInDoubt("c-rebought", routerTestNow) {
		t.Fatalf("a cancelled or refused account is read again within the hour, a working one is not")
	}
}
