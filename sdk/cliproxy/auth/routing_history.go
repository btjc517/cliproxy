package auth

import (
	"math"
	"sort"
	"time"
)

const (
	// Weekly meters are drawn over the last week, 5-hour meters over the last day.
	longHistorySpan  = 7 * 24 * time.Hour
	longHistoryStep  = 30 * time.Minute
	shortHistorySpan = 24 * time.Hour
	shortHistoryStep = 10 * time.Minute
	burnedSpan       = 24 * time.Hour
)

// MeterSeries is one meter's used share on a fixed time grid, for the
// dashboard's allowance chart, with how fast it has been filling.
type MeterSeries struct {
	Name string `json:"name"`
	// Role is what the window is: "week", "short" or "fable".
	Role          string    `json:"role"`
	Long          bool      `json:"long"`
	Start         time.Time `json:"start"`
	StepSeconds   int64     `json:"step_seconds"`
	WindowSeconds int64     `json:"window_seconds,omitempty"`
	// Used is the used share in thousandths at Start + i*step, or null before
	// the first reading. The last point is at or before now; Utilization is now.
	Used []*int `json:"used"`
	// Utilization and ResetAt are the meter now, after any reset since the last reading.
	Utilization float64   `json:"utilization"`
	ResetAt     time.Time `json:"reset_at,omitempty"`
	FirstAt     time.Time `json:"first_at"`
	// LastAt is the latest reading; a meter with none for a while is idle.
	LastAt time.Time `json:"last_at"`
	// BurnPerHour is the recent fill rate the scorer uses, as a share per hour.
	BurnPerHour *float64 `json:"burn_per_hour,omitempty"`
	// Burned is the share used between BurnedSince and now, counting usage
	// on both sides of a reset. BurnedSince is 24 hours ago, or the first
	// reading when history is shorter.
	Burned      float64   `json:"burned"`
	BurnedSince time.Time `json:"burned_since"`
}

// MeterHistory returns, per credential, the shared windows and the Fable
// allowance as series for the dashboard. Credentials with no readings are
// left out.
func (s *RoutingState) MeterHistory(authIDs []string, now time.Time) map[string][]MeterSeries {
	out := make(map[string][]MeterSeries)
	for _, id := range authIDs {
		account := s.account(id)
		if account == nil {
			continue
		}
		var series []MeterSeries
		for name, meter := range account.Meters {
			role := meterRole(account.Provider, meter)
			if meter == nil || (role != meterRoleWeek && role != meterRoleShort && role != meterRoleFable) {
				continue
			}
			samples := account.History[name]
			if len(samples) == 0 {
				continue
			}
			one := meterSeries(*meter, samples, now)
			one.Role = role
			series = append(series, one)
		}
		if len(series) == 0 {
			continue
		}
		sort.Slice(series, func(i, j int) bool { return seriesOrder(series[i]) < seriesOrder(series[j]) })
		out[id] = series
	}
	return out
}

// seriesOrder puts the short window first, then the week, then Fable.
func seriesOrder(series MeterSeries) int {
	switch series.Role {
	case meterRoleShort:
		return 0
	case meterRoleWeek:
		return 1
	}
	return 2
}

func meterSeries(meter Meter, samples []MeterSample, now time.Time) MeterSeries {
	long := meterIsLong(&meter)
	span, step := shortHistorySpan, shortHistoryStep
	if long {
		span, step = longHistorySpan, longHistoryStep
	}
	effective, wasReset := effectiveMeter(meter, now)
	series := MeterSeries{
		Name:          meter.Name,
		Long:          long,
		StepSeconds:   int64(step / time.Second),
		WindowSeconds: int64(meter.Window / time.Second),
		Utilization:   effective.Utilization,
		ResetAt:       effective.ResetAt,
		FirstAt:       samples[0].At,
		LastAt:        samples[len(samples)-1].At,
	}
	if !wasReset {
		if rate, known := burnRate(samples, now, meterBurnLookback(&meter)); known {
			series.BurnPerHour = &rate
		}
	}
	series.Burned, series.BurnedSince = burnedSince(meter, samples, now.Add(-burnedSpan))

	start := now.Add(-span).Truncate(step)
	series.Start = start
	steps := int(now.Sub(start)/step) + 1
	series.Used = make([]*int, steps)
	next := 0
	var last *MeterSample
	for i := 0; i < steps; i++ {
		at := start.Add(time.Duration(i) * step)
		for next < len(samples) && !samples[next].At.After(at) {
			last = &samples[next]
			next++
		}
		if last == nil {
			continue
		}
		used := last.Utilization
		if resetBetween(meter, last.At, at) {
			used = 0
		}
		value := int(math.Round(used * 1000))
		series.Used[i] = &value
	}
	return series
}

// resetBetween reports whether the meter's window certainly reset after a
// reading at from and by to. Weekly windows reset on a fixed weekly grid
// anchored at the last reported reset; a 5-hour window resets at its
// reported time, or at the latest one window after the reading.
func resetBetween(meter Meter, from, to time.Time) bool {
	if !to.After(from) {
		return false
	}
	if meter.Window <= 0 {
		return !meter.ResetAt.IsZero() && meter.ResetAt.After(from) && !meter.ResetAt.After(to)
	}
	if meterIsLong(&meter) {
		if meter.ResetAt.IsZero() {
			return false
		}
		// The first reset on the grid after from.
		k := math.Floor(float64(meter.ResetAt.Sub(from)) / float64(meter.Window))
		first := meter.ResetAt.Add(-time.Duration(k) * meter.Window)
		if !first.After(from) {
			first = first.Add(meter.Window)
		}
		return !first.After(to)
	}
	if !meter.ResetAt.IsZero() && meter.ResetAt.After(from) && !meter.ResetAt.After(to) {
		return true
	}
	return to.Sub(from) >= meter.Window
}

// burnedSince sums how much of the meter was used from since to the last
// sample. After a reset, known from the meter's window or from a drop of more
// than meterResetDrop, the new reading counts in full. It returns the start
// actually covered: since, or the first reading.
func burnedSince(meter Meter, samples []MeterSample, since time.Time) (float64, time.Time) {
	begin := sort.Search(len(samples), func(i int) bool { return !samples[i].At.Before(since) })
	covered := since
	switch {
	case begin < len(samples) && samples[begin].At.Equal(since):
		// A reading exactly at the start is its own baseline.
	case begin > 0:
		// Otherwise the reading just before the span is the baseline.
		begin--
	case len(samples) > 0:
		covered = samples[0].At
	}
	if begin >= len(samples) {
		return 0, covered
	}
	total, high := 0.0, samples[begin].Utilization
	for i := begin + 1; i < len(samples); i++ {
		u := samples[i].Utilization
		switch {
		case u < high-meterResetDrop || resetBetween(meter, samples[i-1].At, samples[i].At):
			total += u
			high = u
		case u > high:
			total += u - high
			high = u
		}
	}
	return total, covered
}
