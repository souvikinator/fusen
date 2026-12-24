package agents

import "strings"

// shellWords splits a command into the words sh would run, for what shellQuote writes: blanks between words, '…' as it
// is, and \ before any character outside quotes. ok is false for a command fusen doesn't write: one with a quote left
// open or a double quote.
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
		case '"':
			return nil, false
		case '\'':
			length := strings.IndexByte(command[at+1:], '\'')
			if length < 0 {
				return nil, false
			}
			word.WriteString(command[at+1 : at+1+length])
			at += 1 + length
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
