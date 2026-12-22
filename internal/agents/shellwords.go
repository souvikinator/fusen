package agents

import "strings"

// shellWords splits a command into the words sh would run, for the quoting fusen writes and older versions wrote:
// blanks between words, '…' as it is, "…" with \ before " \ $ ` or a newline standing for that character, and \
// before any character outside quotes. It expands nothing. ok is false when a quote is left open.
func shellWords(command string) (words []string, ok bool) {
	var word strings.Builder
	inWord := false
	for at := 0; at < len(command); at++ {
		c := command[at]
		switch c {
		case ' ', '\t', '\n':
			if inWord {
				words = append(words, word.String())
				word.Reset()
				inWord = false
			}
			continue
		case '\'', '"':
			end, closed := quoted(command, at, &word)
			if !closed {
				return nil, false
			}
			at = end
		case '\\':
			if at+1 < len(command) {
				at++
				word.WriteByte(command[at])
			}
		default:
			word.WriteByte(c)
		}
		inWord = true
	}
	if inWord {
		words = append(words, word.String())
	}
	return words, true
}

// quoted writes what the quotes opening at command[start] hold to word, and says where they close. closed is false
// when they don't.
func quoted(command string, start int, word *strings.Builder) (end int, closed bool) {
	if command[start] == '\'' {
		inside := strings.IndexByte(command[start+1:], '\'')
		if inside < 0 {
			return 0, false
		}
		word.WriteString(command[start+1 : start+1+inside])
		return start + 1 + inside, true
	}
	for at := start + 1; at < len(command); at++ {
		c := command[at]
		switch {
		case c == '"':
			return at, true
		case c == '\\' && at+1 < len(command) && strings.IndexByte("\"\\$`\n", command[at+1]) >= 0:
			at++
			word.WriteByte(command[at])
		default:
			word.WriteByte(c)
		}
	}
	return 0, false
}
