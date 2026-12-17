//go:build ruleguard

// Package lint holds fusen's own lint rules, run by gocritic's ruleguard (see .golangci.yml).
package lint

import "github.com/quasilyte/go-ruleguard/dsl"

func noInitInCondition(m dsl.Matcher) {
	m.Match(`if $init; $cond { $*_ }`, `if $init; $cond { $*_ } else { $*_ }`).
		Report(`assign on its own line, then test it: no statement before an if's condition`)
	m.Match(`switch $init; $tag { $*_ }`, `switch $init; { $*_ }`, `switch $init; $x := $y.(type) { $*_ }`).
		Report(`assign on its own line, then switch on it: no statement before a switch's tag`)
}
