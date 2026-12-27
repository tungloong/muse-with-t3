import { createFileRoute } from "@tanstack/react-router";

import { MuseWorkspace } from "../muse/MuseBrowser";

export const Route = createFileRoute("/_chat/muse")({ component: MuseWorkspace });
