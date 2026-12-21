package core

import "strings"

const CurrentLocation = "podbara"
const DeliveryLocation = "delivery"

// MenuLocation also accepts archived codes for order history.
func MenuLocation(code string) (string, error) {
	switch code = strings.ToLower(strings.TrimSpace(code)); code {
	case "":
		return CurrentLocation, nil
	case "telep", CurrentLocation, DeliveryLocation:
		return code, nil
	default:
		return "", ErrInvalidInput
	}
}

// LiveLocation is for public catalog and location controls, never historical snapshots.
func LiveLocation(code string) (string, error) {
	location, err := MenuLocation(code)
	if err != nil {
		return "", err
	}
	if location != CurrentLocation && location != DeliveryLocation {
		return "", ErrRestaurantClosed
	}
	return location, nil
}
