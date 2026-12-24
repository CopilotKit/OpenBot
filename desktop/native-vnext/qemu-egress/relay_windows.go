package main

import (
	"context"
	"fmt"
)

// Not built for Windows yet: the guest's `host.docker.internal` reaches nothing there, so a Bot
// cannot open the person's own local services on native Windows. Regular Desktop on Windows can.
// Listener ownership would come from GetExtendedTcpTable and the process tree.
func refuseOpenBotListener(context.Context, int, uint16) error {
	return fmt.Errorf("destination is unavailable to the guest")
}
