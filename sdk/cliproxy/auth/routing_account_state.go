package auth

import (
	"regexp"
	"sort"
	"strings"
	"time"
)

// Account state codes. One code says what an account can do right now, and
// every dashboard screen reads it instead of working it out again.
const (
	AccountStateReady       = "ready"
	AccountStateReserve     = "reserve"
	AccountStateOff         = "off"
	AccountStateSignIn      = "sign_in"
	AccountStateRefused     = "refused"
	AccountStateError       = "error"
	AccountStateUsedUp      = "used_up"
	AccountStateResting     = "resting"
	AccountStateUnavailable = "unavailable"
)

// Lane keys. A lane is one kind of work an account is judged for. Claude
// meters Fable on its own allowance, so a Claude account can be out of Fable
// while it still serves every other model: two lanes. Codex has one.
const (
	LaneFable = "fable"
	LaneOther = "other"
	LaneAll   = "all"
)

// longHoldMin is how long a hold must last to read as used up, not resting,
// when no meter says which it is.
const longHoldMin = 6 * time.Hour

// AccountStateView is the one answer to "what can this account do now".
type AccountStateView struct {
	// Code is one of the AccountState constants.
	Code string `json:"code"`
	// Text says the state in a few words: "Ready", "Week used up".
	Text string `json:"text"`
	// Detail is the provider's or the proxy's own wording, when there is one.
	Detail string `json:"detail,omitempty"`
	// Until is when the account comes back by itself, when that is known.
	Until time.Time `json:"until,omitzero"`
	// Usable reports whether a new session of some model would go here now.
	Usable bool `json:"usable"`
	// ReadAt is the newest reading of any of the account's limits.
	ReadAt time.Time `json:"read_at,omitzero"`
	// Lanes says the same per kind of work, in a fixed order.
	Lanes []AccountLaneView `json:"lanes"`
}

// AccountLaneView is what one account can do for one kind of work.
type AccountLaneView struct {
	Key   string `json:"key"`
	Title string `json:"title,omitempty"`
	// Usable reports whether a new session of this kind would go here now.
	Usable bool `json:"usable"`
	// Standby marks a usable account held back while a higher tier has room.
	Standby bool `json:"standby,omitempty"`
	// Reason says why the lane is not usable.
	Reason string `json:"reason,omitempty"`
	// Until is when the lane opens again by itself, when that is known.
	Until time.Time `json:"until,omitzero"`
	// Left is the share of allowance left for this kind of work, from 0 to
	// 1: what the fullest long window it draws on has left. Nil with no reading.
	Left *float64 `json:"left,omitempty"`
	// Meter names the window Left is read from, and ResetAt is its reset.
	Meter   string    `json:"meter,omitempty"`
	ResetAt time.Time `json:"reset_at,omitzero"`
}

// LaneSummary counts one provider's accounts for one kind of work.
type LaneSummary struct {
	Provider string `json:"provider"`
	Key      string `json:"key"`
	Title    string `json:"title,omitempty"`
	// Model is the model the lane is judged with.
	Model string `json:"model,omitempty"`
	// Usable is how many accounts would take a new session of this kind now,
	// out of Total signed in.
	Usable int `json:"usable"`
	Total  int `json:"total"`
	// Next is the account the next new session of this kind goes to, when the
	// scorer places sessions.
	Next string `json:"next,omitempty"`
}

type routeLane struct {
	Key   string
	Title string
	Model string
}

var signInFailure = regexp.MustCompile(`(?i)401|403|unauthor|invalid[ _-]grant|refresh|sign|login|expired|revoked`)

// signInBlocked reports whether the credential cannot be used until someone
// signs in again, and what says so. It covers what the accounts list calls a
// persistent sign-in failure: a terminal unauthorized answer, an access token
// that has expired without a refresh, or a failed refresh.
func signInBlocked(auth *Auth, now time.Time) (detail string, blocked bool) {
	if auth == nil {
		return "", false
	}
	message := strings.TrimSpace(auth.StatusMessage)
	if hasUnauthorizedAuthFailure(auth) {
		return message, true
	}
	if exp, ok := auth.AccessTokenExpirationTime(); ok && !exp.IsZero() && !exp.After(now) {
		if message == "" {
			message = "The access token expired and has not been renewed"
		}
		return message, true
	}
	if strings.EqualFold(message, "token expired") || (auth.Status == StatusError && signInFailure.MatchString(message)) {
		return message, true
	}
	return "", false
}

// lanesFor lists the kinds of work a provider's accounts are judged for and
// the model each is judged with. Claude gets a Fable lane once any account
// reports a Fable allowance.
func (s *RoutingState) lanesFor(provider string, auths []*Auth) []routeLane {
	if !strings.EqualFold(provider, "claude") {
		return []routeLane{{Key: LaneAll, Model: s.lastModelFor(provider)}}
	}
	var fable, other string
	var otherAt time.Time
	hasFable := false
	for _, auth := range auths {
		account := s.account(auth.ID)
		if account == nil {
			continue
		}
		for _, meter := range account.Meters {
			if meter == nil {
				continue
			}
			if meterRole(provider, meter) == meterRoleFable {
				hasFable = true
			}
			for _, model := range meter.Models {
				// The newest Fable model sorts last by name.
				if claudeModelFamily(model) == "fable" && model > fable {
					fable = model
				}
			}
		}
		if last := account.Facts.LastModel; last != "" && claudeModelFamily(last) != "fable" && account.Facts.ObservedAt.After(otherAt) {
			other, otherAt = last, account.Facts.ObservedAt
		}
	}
	if !hasFable {
		return []routeLane{{Key: LaneAll, Model: s.lastModelFor(provider)}}
	}
	if fable == "" {
		fable = "claude-fable"
	}
	return []routeLane{
		{Key: LaneFable, Title: "Fable", Model: fable},
		{Key: LaneOther, Title: "Other models", Model: other},
	}
}

// accountState works out what one account can do now, for each lane. It uses
// the checks the router itself makes before it places a session: the
// credential's block, the provider's refusal and the meters the model draws on.
func accountState(auth *Auth, account *accountRouting, lanes []routeLane, now time.Time) AccountStateView {
	provider := strings.ToLower(strings.TrimSpace(auth.Provider))
	if account == nil {
		account = &accountRouting{}
	}
	state := AccountStateView{Lanes: make([]AccountLaneView, 0, len(lanes))}
	for _, meter := range account.Meters {
		if meter != nil && meter.ObservedAt.After(state.ReadAt) {
			state.ReadAt = meter.ObservedAt
		}
	}

	blocked := true
	signInDetail, signIn := signInBlocked(auth, now)
	switch {
	case auth.Disabled || auth.Status == StatusDisabled:
		state.Code, state.Text = AccountStateOff, "Off"
	case signIn:
		state.Code, state.Text, state.Detail = AccountStateSignIn, "Sign-in blocked", signInDetail
	default:
		blocked = false
	}
	if !blocked {
		if _, refused := account.Health.refusedReason(now); refused {
			blocked = true
			state.Code, state.Text, state.Detail = AccountStateRefused, "Refused by the provider", account.Health.LastFailureCode
		}
	}
	if !blocked {
		held, _, next := isAuthBlockedForModel(auth, "", now)
		spent, isSpent := sharedMeterSpent(provider, account, now)
		switch {
		case held && next.After(now):
			blocked = true
			state.Until = next
			if isSpent || auth.Quota.Exceeded || next.Sub(now) > longHoldMin {
				state.Code, state.Text = AccountStateUsedUp, "Used up"
				if isSpent {
					state.Text = capitalize(meterTitle(provider, &spent)) + " used up"
				}
			} else {
				state.Code, state.Text = AccountStateResting, "Resting"
			}
		case auth.Status == StatusError:
			blocked = true
			state.Code, state.Text, state.Detail = AccountStateError, "Error", strings.TrimSpace(auth.StatusMessage)
		case held:
			blocked = true
			state.Code, state.Text = AccountStateUnavailable, "Unavailable"
		case isSpent:
			blocked = true
			state.Until = spent.ResetAt
			state.Code, state.Text = AccountStateUsedUp, capitalize(meterTitle(provider, &spent))+" used up"
		}
	}

	for _, lane := range lanes {
		view := AccountLaneView{Key: lane.Key, Title: lane.Title}
		if binding, found := laneBinding(provider, account, lane.Model, now); found {
			left := 1 - binding.Utilization
			if left < 0 {
				left = 0
			}
			view.Left, view.Meter, view.ResetAt = &left, binding.Name, binding.ResetAt
		}
		switch {
		case blocked:
			view.Reason, view.Until = state.Text, state.Until
		default:
			if held, _, next := isAuthBlockedForModel(auth, lane.Model, now); held {
				view.Reason = "Unavailable"
				if next.After(now) {
					view.Reason, view.Until = "Resting", next
				}
			} else if spent, isSpent := laneMeterSpent(provider, account, lane.Model, now); isSpent {
				view.Reason, view.Until = capitalize(meterTitle(provider, &spent))+" used up", spent.ResetAt
			} else {
				view.Usable = true
			}
		}
		if view.Usable {
			state.Usable = true
		}
		state.Lanes = append(state.Lanes, view)
	}
	if !blocked {
		state.Code, state.Text = AccountStateReady, "Ready"
		if !state.Usable && len(state.Lanes) > 0 {
			// Every kind of work is out, each for its own reason: say the
			// one that ends last, since that is when the account is back.
			last := state.Lanes[0]
			for _, lane := range state.Lanes[1:] {
				if lane.Until.After(last.Until) {
					last = lane
				}
			}
			state.Code, state.Text, state.Until = AccountStateUsedUp, last.Reason, last.Until
			if strings.HasPrefix(last.Reason, "Resting") || last.Reason == "Unavailable" {
				state.Code = AccountStateResting
			}
		}
	}
	return state
}

// sharedMeterSpent returns a used-up window every model draws on, the one
// that resets last when there are two.
func sharedMeterSpent(provider string, account *accountRouting, now time.Time) (Meter, bool) {
	var out Meter
	found := false
	for name, meter := range account.Meters {
		if meter == nil || !isSharedMeterName(name) {
			continue
		}
		if effective, spent := meterSpent(*meter, now); spent && (!found || effective.ResetAt.After(out.ResetAt)) {
			out, found = effective, true
		}
	}
	return out, found
}

// laneMeterSpent returns a used-up window that a request for model draws on.
func laneMeterSpent(provider string, account *accountRouting, model string, now time.Time) (Meter, bool) {
	var out Meter
	found := false
	for _, meter := range account.Meters {
		if !meterAppliesToModel(provider, meter, model) {
			continue
		}
		if effective, spent := meterSpent(*meter, now); spent && (!found || effective.ResetAt.After(out.ResetAt)) {
			out, found = effective, true
		}
	}
	return out, found
}

// laneBinding returns the fullest long window a request for model draws on,
// as it stands now: the one that decides how much of that work is left.
func laneBinding(provider string, account *accountRouting, model string, now time.Time) (Meter, bool) {
	var out Meter
	found := false
	for _, meter := range account.Meters {
		if !meterAppliesToModel(provider, meter, model) || !meterIsLong(meter) {
			continue
		}
		effective, _ := effectiveMeter(*meter, now)
		if !found || effective.Utilization > out.Utilization || (effective.Utilization == out.Utilization && effective.Name < out.Name) {
			out, found = effective, true
		}
	}
	return out, found
}

// markStandby flags, per lane, the usable accounts in a lower priority tier
// than another usable account: the router leaves those until the tier above
// has no room. An account usable only on standby is in reserve.
func markStandby(auths []*Auth, states map[string]AccountStateView) {
	lanes := 0
	for _, state := range states {
		if len(state.Lanes) > lanes {
			lanes = len(state.Lanes)
		}
	}
	for index := 0; index < lanes; index++ {
		top, any := 0, false
		for _, auth := range auths {
			state, ok := states[auth.ID]
			if !ok || index >= len(state.Lanes) || !state.Lanes[index].Usable {
				continue
			}
			if priority := authPriority(auth); !any || priority > top {
				top, any = priority, true
			}
		}
		for _, auth := range auths {
			state, ok := states[auth.ID]
			if !ok || index >= len(state.Lanes) || !state.Lanes[index].Usable {
				continue
			}
			state.Lanes[index].Standby = authPriority(auth) < top
		}
	}
	for id, state := range states {
		if state.Code != AccountStateReady {
			continue
		}
		reserve := state.Usable
		for _, lane := range state.Lanes {
			if lane.Usable && !lane.Standby {
				reserve = false
			}
		}
		if reserve {
			state.Code, state.Text = AccountStateReserve, "Reserve"
			states[id] = state
		}
	}
}

// providerStates works out every account's state for one provider, and the
// count of usable accounts per lane.
func (s *RoutingState) providerStates(provider string, auths []*Auth, now time.Time) (map[string]AccountStateView, []LaneSummary) {
	lanes := s.lanesFor(provider, auths)
	states := make(map[string]AccountStateView, len(auths))
	for _, auth := range auths {
		states[auth.ID] = accountState(auth, s.account(auth.ID), lanes, now)
	}
	markStandby(auths, states)
	summaries := make([]LaneSummary, 0, len(lanes))
	for index, lane := range lanes {
		summary := LaneSummary{Provider: provider, Key: lane.Key, Title: lane.Title, Model: lane.Model, Total: len(auths)}
		for _, auth := range auths {
			if states[auth.ID].Lanes[index].Usable {
				summary.Usable++
			}
		}
		summaries = append(summaries, summary)
	}
	return states, summaries
}

// sortedProviders returns the keys of byProvider in a fixed order.
func sortedProviders(byProvider map[string][]*Auth) []string {
	providers := make([]string, 0, len(byProvider))
	for provider := range byProvider {
		providers = append(providers, provider)
	}
	sort.Strings(providers)
	return providers
}
