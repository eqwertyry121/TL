package core

import "strings"

func MenuLocation(code string) (string, error) {
	switch code = strings.ToLower(strings.TrimSpace(code)); code {
	case "", "telep":
		return "telep", nil
	case "podbara":
		return code, nil
	default:
		return "", ErrInvalidInput
	}
}
