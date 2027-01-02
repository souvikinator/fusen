package store

// firstFormat is the format of the first release. Pages are never older.
const firstFormat = 3

type step func(d *state)

// steps upgrade saved pages from one format to the next. To change the saved shape, append a step.
var steps = []step{sourceOfVersions}

// sourceOfVersions gives each version the state its copy was served as until then: its checksum.
func sourceOfVersions(d *state) {
	for _, version := range d.Versions {
		version.Source = version.Checksum
	}
}

// formatAfter is the format of pages that have been through the steps.
func formatAfter(steps []step) int { return firstFormat + len(steps) }

// migrate runs the steps the state hasn't been through, and says whether there were any.
func migrate(d *state, steps []step) (ran bool) {
	missing := steps[d.Format-firstFormat:]
	for _, upgrade := range missing {
		upgrade(d)
	}
	d.Format = formatAfter(steps)
	return len(missing) > 0
}
