// Page views go to the app's PostHog project without cookies or stored ids, through the Worker's /ph proxy, and only
// after the page has loaded, so analytics never compete with it.
import posthog from "posthog-js";

const start = () =>
  setTimeout(() => {
    posthog.init("phc_ksR9GhRebVK7mepaLCi6iw68bZpmaPD4zTiWkHe26Ppr", {
      api_host: "/ph",
      ui_host: "https://us.posthog.com",
      cookieless_mode: "always",
      person_profiles: "never",
      disable_external_dependency_loading: true,
      advanced_disable_flags: true,
      disable_session_recording: true,
      disable_surveys: true,
      capture_heatmaps: false,
      capture_dead_clicks: false,
    });
  });

if (document.readyState === "complete") start();
else addEventListener("load", start);
