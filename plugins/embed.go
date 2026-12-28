// Package plugins embeds the skill of fusen's plugin, so `fusen install` writes the same text the plugin lists carry.
package plugins

import (
	"bytes"
	_ "embed"
)

// SkillName is the name the skill has in the plugin.
const SkillName = "fusen"

//go:embed fusen/skills/fusen/SKILL.md
var skill []byte

// Skill is the skill file under the given name: what an agent should know about fusen.
func Skill(name string) []byte {
	return bytes.Replace(skill, []byte("name: "+SkillName), []byte("name: "+name), 1)
}
