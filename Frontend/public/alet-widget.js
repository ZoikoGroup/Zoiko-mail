/**
 * Adds the Zoiko Mail public assistant to a website.
 *
 *   <script async src="https://APP-ADDRESS/alet-widget.js"
 *           data-contact="mailto:support@zoikomail.com"></script>
 *
 * The assistant runs in a frame on the app's own address, so this website's
 * scripts cannot read it and it cannot read this website. APP-ADDRESS must
 * list this website in ALET_EMBED_ORIGINS, or the browser refuses the frame
 * and the contact link below is shown instead.
 */
(function () {
  "use strict";
  var script = document.currentScript;
  if (!script || window.__zoikoAlet) return;
  window.__zoikoAlet = true;

  var origin = new URL(script.src).origin;
  var contact = script.getAttribute("data-contact") || "";
  var phone = window.matchMedia("(max-width: 600px)");
  var open = false;
  var known = false;
  var gone = false;
  var alive = false;
  var loads = 0;
  var link = null;
  var hidden = [];
  var overflow = "";

  var frame = document.createElement("iframe");
  frame.src = origin + "/alet/embed";
  frame.title = "Zoiko Mail assistant";
  frame.referrerPolicy = "no-referrer";
  // For speaking a question. The browser still asks the visitor first.
  frame.allow = "microphone " + origin;
  frame.setAttribute("allowtransparency", "true");

  function size() {
    var full = open && phone.matches;
    var css = "position:fixed;border:0;margin:0;padding:0;background:transparent;color-scheme:normal;z-index:2147483000;";
    if (!known) css += "right:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none;";
    else if (full) {
      // Above the phone's keyboard, not behind it.
      var seen = window.visualViewport;
      css += seen
        ? "left:0;top:" + seen.offsetTop + "px;width:100%;height:" + seen.height + "px;"
        : "inset:0;width:100%;height:100%;";
    }
    else if (open)
      // Ends below the site's own menu, unless the window is very low.
      css +=
        "right:16px;bottom:16px;width:clamp(360px,32vw,440px);height:min(760px,max(min(420px,calc(100vh - 32px)),calc(100vh - 140px)));" +
        "border-radius:16px;box-shadow:0 18px 50px rgba(10,46,87,.3);";
    else css += "right:8px;bottom:8px;width:80px;height:80px;";
    frame.style.cssText = css;
    block(full);
  }

  // While it fills a phone's screen, the page behind is really out of reach.
  function block(on) {
    if (on === hidden.length > 0) return;
    if (on) {
      hidden = Array.prototype.filter.call(document.body.children, function (el) {
        return el !== frame && !el.inert;
      });
      overflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = overflow;
    }
    hidden.forEach(function (el) {
      el.inert = on;
    });
    if (!on) hidden = [];
  }

  function layout() {
    size();
    if (frame.contentWindow) {
      frame.contentWindow.postMessage({ source: "zoiko-alet-host", type: "layout", sheet: phone.matches }, origin);
    }
  }

  function keyboard() {
    if (open && phone.matches) size();
  }

  // Also when it stops while open: the page must be usable again.
  function giveUp() {
    if (gone) return;
    gone = true;
    open = false;
    block(false);
    window.removeEventListener("message", onMessage);
    phone.removeEventListener("change", layout);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", keyboard);
      window.visualViewport.removeEventListener("scroll", keyboard);
    }
    frame.remove();
    offerContact();
  }

  function offerContact() {
    if (link || !/^(https:|mailto:)/i.test(contact)) return;
    link = document.createElement("a");
    link.href = contact;
    link.textContent = "Contact Zoiko Mail";
    link.style.cssText =
      "position:fixed;right:16px;bottom:16px;z-index:2147483000;padding:12px 16px;border-radius:10px;" +
      "background:#0a2e57;color:#fff;font:600 16px/1.3 system-ui,sans-serif;text-decoration:underline;";
    document.body.appendChild(link);
  }

  // The app's address may have been out of reach when the page opened.
  function reload() {
    if (known || gone || alive || loads >= 10) return;
    loads += 1;
    frame.src = origin + "/alet/embed";
    setTimeout(reload, 30000);
  }

  function onMessage(event) {
    if (event.origin !== origin || event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || data.source !== "zoiko-alet") return;
    if (data.type === "ready") return layout();
    if (data.type !== "state") return;
    // Not yet: it goes on trying by itself, with the contact link meanwhile.
    if (data.later) {
      alive = true;
      return offerContact();
    }
    if (!data.available) return giveUp();
    known = true;
    // It was only slow to start.
    if (link) link.remove();
    link = null;
    open = data.open === true;
    layout();
  }

  function start() {
    window.addEventListener("message", onMessage);
    phone.addEventListener("change", layout);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", keyboard);
      window.visualViewport.addEventListener("scroll", keyboard);
    }
    size();
    document.body.appendChild(frame);
    setTimeout(function () {
      if (!known && !gone) offerContact();
    }, 15000);
    setTimeout(reload, 30000);
  }

  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
