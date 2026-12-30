import { isStremioWebUrl } from "../utils/stremioOrigin";

// The app's API gives access to files and players, so it must never be exposed to any other site.
if (isStremioWebUrl(window.location.href)) {
    require("./app");
}
