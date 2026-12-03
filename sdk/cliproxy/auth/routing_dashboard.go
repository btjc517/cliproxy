package auth

import (
	"sort"
	"strings"
	"time"
)

// RouterView is what the dashboard shows about routing: each credential's
// meters and health, how the scored selector would rank a new session now,
// and how its shadow picks compared with the live ones.
type RouterView struct {
	Mode        string                       `json:"mode"`
	Headroom    map[string]float64           `json:"headroom,omitempty"`
	MaxSessions int                          `json:"max_sessions"`
	Accounts    map[string]RouterAccountView `json:"accounts"`
	// Lanes counts each provider's usable accounts per kind of work. With the
	// account states it is the only source for "how many accounts work now".
	Lanes    []LaneSummary   `json:"lanes"`
	Rankings []RouterRanking `json:"rankings,omitempty"`
	Shadow   *ShadowSummary  `json:"shadow,omitempty"`
	// ResetMode is "auto" when resets are used automatically, else "off".
	ResetMode string `json:"reset_mode"`
	// ResetSuggestions are the resets worth using now, best first.
	ResetSuggestions []ResetSuggestion `json:"reset_suggestions,omitempty"`
	// ResetEvents are the recorded uses of resets, newest first.
	ResetEvents []ResetEvent `json:"reset_events,omitempty"`
}

// RouterAccountView is one credential's meters and health.
type RouterAccountView struct {
	// State says what the account can do right now.
	State          AccountStateView `json:"state"`
	Meters         []MeterView      `json:"meters"`
	BindingClaim   string           `json:"binding_claim,omitempty"`
	OverageStatus  string           `json:"overage_status,omitempty"`
	Refused        string           `json:"refused,omitempty"`
	ActiveSessions int              `json:"active_sessions"`
	ObservedAt     time.Time        `json:"observed_at,omitempty"`
	// Resets are the account's usage resets with advice on each.
	Resets []ResetGrantView `json:"resets,omitempty"`
	// ResetsObservedAt is when the resets were last read from the provider.
	ResetsObservedAt time.Time `json:"resets_observed_at,omitzero"`
}

// MeterView is one meter as the dashboard draws it.
type MeterView struct {
	Name string `json:"name"`
	// Role is what the window is, whatever the provider calls it: "week",
	// "short", "fable", "model" or "extra".
	Role          string    `json:"role"`
	Title         string    `json:"title"`
	Utilization   float64   `json:"utilization"`
	ResetAt       time.Time `json:"reset_at,omitempty"`
	WindowSeconds int64     `json:"window_seconds,omitempty"`
	Status        string    `json:"status,omitempty"`
	Models        []string  `json:"models,omitempty"`
	ObservedAt    time.Time `json:"observed_at"`
	// ResetSinceReading reports that the window reset after the last reading,
	// so Utilization is the fresh window's zero.
	ResetSinceReading bool     `json:"reset_since_reading,omitempty"`
	BurnPerHour       *float64 `json:"burn_per_hour,omitempty"`
	Long              bool     `json:"long"`
	// Spent reports that the router counts the window as used up until its
	// reset, which can be a little before the reading reaches 100%.
	Spent bool `json:"spent,omitempty"`
}

// RouterRanking is the scored selector's ranking for one provider.
type RouterRanking struct {
	Provider string `json:"provider"`
	// Lane is the kind of work the ranking is for, and Title its name.
	Lane       string           `json:"lane"`
	Title      string           `json:"title,omitempty"`
	Model      string           `json:"model,omitempty"`
	Candidates []RouteCandidate `json:"candidates"`
}

// Dashboard builds the dashboard view for the given credentials.
func (s *RoutingState) Dashboard(auths []*Auth, now time.Time) RouterView {
	mode, cfg := s.Scorer()
	scorer := NewScoredSelector(cfg, s)
	view := RouterView{
		Mode:        mode,
		Headroom:    scorer.cfg.Headroom,
		MaxSessions: scorer.cfg.maxSessions(),
		Accounts:    make(map[string]RouterAccountView),
	}
	sessions := s.activeSessions(now)
	view.ResetMode = ResetModeOff
	var resets map[string][]ResetGrantView
	if s != nil {
		s.mu.Lock()
		resets, view.ResetSuggestions = s.resetViews(auths, now)
		view.ResetMode = NormalizeResetMode(s.resetMode)
		for i := len(s.resetEvents) - 1; i >= 0; i-- {
			view.ResetEvents = append(view.ResetEvents, s.resetEvents[i])
		}
		s.mu.Unlock()
	}
	byProvider := make(map[string][]*Auth)
	for _, auth := range auths {
		if auth == nil {
			continue
		}
		provider := strings.ToLower(strings.TrimSpace(auth.Provider))
		byProvider[provider] = append(byProvider[provider], auth)
		account := s.account(auth.ID)
		if account == nil {
			// No reading yet: the account still has a state.
			view.Accounts[auth.ID] = RouterAccountView{Meters: []MeterView{}}
			continue
		}
		accountView := RouterAccountView{
			BindingClaim:   account.Facts.BindingClaim,
			OverageStatus:  account.Facts.OverageStatus,
			ActiveSessions: sessions[auth.ID],
			ObservedAt:     account.Facts.ObservedAt,
		}
		if reason, refused := account.Health.refusedReason(now); refused {
			accountView.Refused = capitalize(reason)
		}
		if account.Resets != nil {
			accountView.Resets = resets[auth.ID]
			accountView.ResetsObservedAt = account.Resets.ObservedAt
		}
		for _, meter := range account.Meters {
			effective, wasReset := effectiveMeter(*meter, now)
			meterView := MeterView{
				Name:              meter.Name,
				Role:              meterRole(provider, meter),
				Title:             meterTitle(provider, meter),
				Utilization:       effective.Utilization,
				ResetAt:           effective.ResetAt,
				WindowSeconds:     int64(meter.Window / time.Second),
				Status:            effective.Status,
				Models:            meter.Models,
				ObservedAt:        meter.ObservedAt,
				ResetSinceReading: wasReset,
				Long:              meterIsLong(meter),
			}
			_, meterView.Spent = meterSpent(*meter, now)
			if !wasReset {
				if rate, known := burnRate(account.History[meter.Name], now, meterBurnLookback(meter)); known {
					meterView.BurnPerHour = &rate
				}
			}
			accountView.Meters = append(accountView.Meters, meterView)
		}
		sort.Slice(accountView.Meters, func(i, j int) bool {
			return meterOrder(accountView.Meters[i]) < meterOrder(accountView.Meters[j])
		})
		view.Accounts[auth.ID] = accountView
	}
	live := mode != "" && mode != "off"
	for _, provider := range sortedProviders(byProvider) {
		candidates := byProvider[provider]
		sort.Slice(candidates, func(i, j int) bool { return candidates[i].ID < candidates[j].ID })
		states, lanes := s.providerStates(provider, candidates, now)
		for id, state := range states {
			accountView := view.Accounts[id]
			accountView.State = state
			view.Accounts[id] = accountView
		}
		for index := range lanes {
			lane := &lanes[index]
			if !live {
				continue
			}
			ranking := RouterRanking{Provider: provider, Lane: lane.Key, Title: lane.Title, Model: lane.Model, Candidates: scorer.Rank(lane.Model, candidates, now)}
			for _, candidate := range ranking.Candidates {
				if !candidate.Excluded {
					lane.Next = candidate.AuthID
					break
				}
			}
			view.Rankings = append(view.Rankings, ranking)
		}
		view.Lanes = append(view.Lanes, lanes...)
	}
	if !live {
		return view
	}
	summary := s.shadowSummary(now, 10)
	view.Shadow = &summary
	return view
}

// meterOrder puts the shared week first, then each model's own week, then
// the short window and anything else.
func meterOrder(meter MeterView) string {
	switch meter.Role {
	case meterRoleWeek:
		return "0"
	case meterRoleFable:
		return "1"
	case meterRoleModel:
		return "2" + meter.Name
	case meterRoleShort:
		return "3"
	}
	return "4" + meter.Name
}
