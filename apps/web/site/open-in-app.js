const link = document.querySelector("#open-in-app");
const appURL = document.currentScript.dataset.appUrl;
// iPadOS can request the desktop site with a Mac user agent.
const isiOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

if (isiOS && link && appURL) {
  let fallback;
  const cancel = () => clearTimeout(fallback);
  document.addEventListener("visibilitychange", cancel);
  window.addEventListener("pagehide", cancel);
  link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    cancel();
    // Safari may resume an overdue timer before it reports the handoff to the app.
    fallback = setTimeout(() => {
      fallback = setTimeout(() => {
        if (document.visibilityState === "visible") location.assign(link.href);
      }, 500);
    }, 4500);
    location.assign(appURL);
  });
}
