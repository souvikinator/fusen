// Package plugins embeds the skill of fusen's plugin, so `fusen install` writes the same text the plugin lists carry.
package plugins

import _ "embed"

// Skill is the skill file: what an agent should know about fusen.
//
//go:embed fusen/skills/fusen/SKILL.md
var Skill []byte
