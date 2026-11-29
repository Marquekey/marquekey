package initcmd

import (
	"fmt"
	"strings"
)

const contextLines = 3

type edit struct {
	op   byte
	text string
}

func lines(text string) []string {
	if text == "" {
		return nil
	}
	return strings.Split(strings.TrimSuffix(text, "\n"), "\n")
}

func script(before []string, after []string) []edit {
	table := make([][]int, len(before)+1)
	for i := range table {
		table[i] = make([]int, len(after)+1)
	}
	for i := len(before) - 1; i >= 0; i-- {
		for j := len(after) - 1; j >= 0; j-- {
			if before[i] == after[j] {
				table[i][j] = table[i+1][j+1] + 1
			} else {
				table[i][j] = max(table[i+1][j], table[i][j+1])
			}
		}
	}
	var edits []edit
	i, j := 0, 0
	for i < len(before) && j < len(after) {
		switch {
		case before[i] == after[j]:
			edits = append(edits, edit{' ', before[i]})
			i++
			j++
		case table[i+1][j] >= table[i][j+1]:
			edits = append(edits, edit{'-', before[i]})
			i++
		default:
			edits = append(edits, edit{'+', after[j]})
			j++
		}
	}
	for ; i < len(before); i++ {
		edits = append(edits, edit{'-', before[i]})
	}
	for ; j < len(after); j++ {
		edits = append(edits, edit{'+', after[j]})
	}
	return edits
}

func unifiedDiff(path string, before string, after string, created bool) string {
	edits := script(lines(before), lines(after))
	from := "a/" + path
	if created {
		from = "/dev/null"
	}
	var out strings.Builder
	fmt.Fprintf(&out, "--- %s\n+++ b/%s\n", from, path)
	changed := []int{}
	for index, item := range edits {
		if item.op != ' ' {
			changed = append(changed, index)
		}
	}
	for start := 0; start < len(changed); {
		first := max(changed[start]-contextLines, 0)
		end := start
		for end+1 < len(changed) && changed[end+1]-changed[end] <= 2*contextLines+1 {
			end++
		}
		last := min(changed[end]+contextLines, len(edits)-1)
		oldStart, newStart := 1, 1
		for _, item := range edits[:first] {
			if item.op != '+' {
				oldStart++
			}
			if item.op != '-' {
				newStart++
			}
		}
		oldCount, newCount := 0, 0
		var body strings.Builder
		for _, item := range edits[first : last+1] {
			if item.op != '+' {
				oldCount++
			}
			if item.op != '-' {
				newCount++
			}
			body.WriteString(string(item.op) + item.text + "\n")
		}
		if oldCount == 0 {
			oldStart--
		}
		if newCount == 0 {
			newStart--
		}
		fmt.Fprintf(&out, "@@ -%d,%d +%d,%d @@\n%s", oldStart, oldCount, newStart, newCount, body.String())
		start = end + 1
	}
	return out.String()
}
