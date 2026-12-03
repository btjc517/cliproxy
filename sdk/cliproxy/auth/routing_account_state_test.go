package auth

import (
	"net/http"
	"testing"
	"time"
)

func claudeHeaders(pairs ...string) http.Header {
	headers := http.Header{}
	for i := 0; i+1 < len(pairs); i += 2 {
		headers.Set("Anthropic-Ratelimit-Unified-"+pairs[i], pairs[i+1])
	}
	return headers
}

// A provider that lifts the 5-hour limit stops reporting it. The last reading
// must not stay on the account as a window that looks unused.
func TestSharedWindowAResponseStopsReportingIsDropped(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	reset := unixText(routerTestNow.Add(48 * time.Hour))
	both := claudeHeaders("5h-Utilization", "0.4", "5h-Reset", unixText(routerTestNow.Add(time.Hour)), "7d-Utilization", "0.2", "7d-Reset", reset, "7d_oi-Utilization", "0.3", "7d_oi-Reset", reset)
	state.observeResult(Result{AuthID: "a", Provider: "claude", Model: "claude-fable-5-2", Success: true}, both, routerTestNow)
	if account := state.account("a"); account.Meters["5h"] == nil || account.Meters["7d_oi"] == nil {
		t.Fatalf("meters = %+v, want 5h and the Fable week read", account.Meters)
	}

	// A response with no rate-limit headers says nothing about any window.
	state.observeResult(Result{AuthID: "a", Provider: "claude", Model: "claude-opus-5-5", Success: true}, http.Header{}, routerTestNow.Add(time.Minute))
	if state.account("a").Meters["5h"] == nil {
		t.Fatalf("a response without readings must not drop the 5-hour window")
	}

	weekOnly := claudeHeaders("7d-Utilization", "0.25", "7d-Reset", reset)
	state.observeResult(Result{AuthID: "a", Provider: "claude", Model: "claude-opus-5-5", Success: true}, weekOnly, routerTestNow.Add(2*time.Minute))
	account := state.account("a")
	if account.Meters["5h"] != nil || len(account.History["5h"]) != 0 {
		t.Fatalf("the 5-hour window should be gone once a response stops reporting it: %+v", account.Meters["5h"])
	}
	if account.Meters["7d"] == nil || account.Meters["7d_oi"] == nil {
		t.Fatalf("the week and the Fable week must stay: %+v", account.Meters)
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
	meters(fableOut.ID, 0.3, 0.99)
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

// With every higher tier out, the reserve account is the one in use.
func TestReserveAccountIsNotStandbyWhenItIsAllThatIsLeft(t *testing.T) {
	state := newTestRoutingState(routerTestNow)
	week := routerTestNow.Add(72 * time.Hour)
	out := routerTestAuth("a-out", "codex", "out@example.com")
	setMeter(state, out.ID, "codex", Meter{Name: "primary", Utilization: 1, Window: 7 * 24 * time.Hour, ResetAt: week})
	reserve := routerTestAuth("b-reserve", "codex", "reserve@example.com")
	reserve.Attributes = map[string]string{"priority": "-1"}
	setMeter(state, reserve.ID, "codex", Meter{Name: "primary", Utilization: 0.2, Window: 7 * 24 * time.Hour, ResetAt: week})

	view := state.Dashboard([]*Auth{out, reserve}, routerTestNow)
	if got := view.Accounts[reserve.ID].State; got.Code != AccountStateReady || got.Lanes[0].Standby {
		t.Fatalf("reserve = %+v, want it in use", got)
	}
	if view.Lanes[0].Key != LaneAll || view.Lanes[0].Usable != 1 {
		t.Fatalf("lanes = %+v", view.Lanes)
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
