package brand

import (
	"strconv"
	"strings"
)

func IsDevelopment(version string) bool {
	return strings.Contains(version, "-dev") || version == "" || version == "dev"
}

func CompareVersions(left string, right string) int {
	parse := func(version string) [3]int {
		core, _, _ := strings.Cut(version, "-")
		parts := strings.Split(core, ".")
		var numbers [3]int
		for index := 0; index < 3 && index < len(parts); index++ {
			numbers[index], _ = strconv.Atoi(parts[index])
		}
		return numbers
	}
	a, b := parse(left), parse(right)
	for index := range 3 {
		if a[index] != b[index] {
			if a[index] < b[index] {
				return -1
			}
			return 1
		}
	}
	return 0
}
