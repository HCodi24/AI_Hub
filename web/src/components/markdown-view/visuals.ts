import DOMPurify from "dompurify";
import spinnerStyles from "@/components/spinner/spinner.module.css";
import styles from "./markdown-view.module.css";

const SVG_NS = "http://www.w3.org/2000/svg";

export function createSharedSpinner(size = 22): HTMLSpanElement {
  const wrap = document.createElement("span");
  wrap.className = spinnerStyles.inline;
  wrap.setAttribute("aria-hidden", "true");
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  const add = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
    return el;
  };
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  const orbitDelay = `-${(now % 950).toFixed(1)}ms`;
  const coreDelay = `-${(now % 2000).toFixed(1)}ms`;
  add("ellipse", { cx: "50", cy: "50", rx: "40", ry: "17", transform: "rotate(45 50 50)", stroke: "#6E7BF2", "stroke-width": "5", opacity: "0.18" });
  add("ellipse", { cx: "50", cy: "50", rx: "40", ry: "17", transform: "rotate(-45 50 50)", stroke: "#8CE0FA", "stroke-width": "5", opacity: "0.22" });
  const orbitA = add("ellipse", { class: spinnerStyles.orbitA, cx: "50", cy: "50", rx: "40", ry: "17", transform: "rotate(45 50 50)", stroke: "#6E7BF2", "stroke-width": "7", "stroke-linecap": "round" });
  const orbitB = add("ellipse", { class: spinnerStyles.orbitB, cx: "50", cy: "50", rx: "40", ry: "17", transform: "rotate(-45 50 50)", stroke: "#8CE0FA", "stroke-width": "7", "stroke-linecap": "round" });
  const core = add("path", { class: spinnerStyles.core, d: "M 50 38 L 62 50 L 50 62 L 38 50 Z", fill: "#6E7BF2" });
  orbitA.style.animationDelay = orbitDelay;
  orbitB.style.animationDelay = orbitDelay;
  core.style.animationDelay = coreDelay;
  wrap.append(svg);
  return wrap;
}

function createVisualIcon(kind: "chevron" | "expand" | "shrink" | "download" | "more", size = 14): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const add = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  };
  if (kind === "chevron") {
    add("path", { d: "m6 9 6 6 6-6" });
  } else if (kind === "expand") {
    add("path", { d: "M15 3h6v6" });
    add("path", { d: "M9 21H3v-6" });
    add("path", { d: "M21 3l-7 7" });
    add("path", { d: "M3 21l7-7" });
  } else if (kind === "shrink") {
    add("path", { d: "M4 14h6v6" });
    add("path", { d: "M20 10h-6V4" });
    add("path", { d: "M14 10l7-7" });
    add("path", { d: "M3 21l7-7" });
  } else if (kind === "download") {
    add("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" });
    add("polyline", { points: "7 10 12 15 17 10" });
    add("line", { x1: "12", y1: "15", x2: "12", y2: "3" });
  } else {
    add("circle", { cx: "12", cy: "12", r: "1.4", fill: "currentColor", stroke: "none" });
    add("circle", { cx: "19", cy: "12", r: "1.4", fill: "currentColor", stroke: "none" });
    add("circle", { cx: "5", cy: "12", r: "1.4", fill: "currentColor", stroke: "none" });
  }
  return svg;
}

// Keep generated code out of the document, including the sandbox's HTML parser.
// The blob worker inherits the opaque frame's CSP and has no navigation API.
const runner = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; worker-src blob:; connect-src 'none'">
<script>
onmessage = ({data, ports}) => {
  const worker = new Worker(URL.createObjectURL(new Blob([data], {type:"text/javascript"})));
  worker.onmessage = e => {
    if (e.data instanceof ImageBitmap) ports[0].postMessage(e.data, [e.data]);
    worker.terminate();
  };
  worker.onerror = () => ports[0].postMessage(null);
  setTimeout(() => worker.terminate(), 2000);
};
</script>`;

export function drawingProgram(body: string, t: number) {
  return `const canvas = new OffscreenCanvas(1200,720);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white"; ctx.fillRect(0,0,1200,720); ctx.fillStyle = "black";
    (function(ctx,width,height,t){
      ${body}
    })(ctx,1200,720,${t});
    const bitmap = canvas.transferToImageBitmap();
    postMessage(bitmap,[bitmap]);`;
}

export function saveVisualFile(data: string, filename: string) {
  const link = document.createElement("a");
  link.download = filename;
  link.href = data;
  link.click();
}

function save(data: string, extension: string) {
  saveVisualFile(data, "minh-hoa." + extension);
}

export function createPendingCard(title: string, message: string): HTMLDivElement {
  const pendingCard = document.createElement("div");
  pendingCard.className = styles.visualPending;
  const status = document.createElement("div");
  status.className = styles.visualPendingTitle;
  status.textContent = title;
  const pendingFrame = document.createElement("div");
  pendingFrame.className = styles.visualPendingFrame;
  pendingFrame.setAttribute("role", "status");
  pendingFrame.setAttribute("aria-live", "polite");
  const spinner = createSharedSpinner(22);
  const pendingText = document.createElement("span");
  pendingText.textContent = message;
  pendingFrame.append(spinner, pendingText);
  pendingCard.append(status, pendingFrame);
  return pendingCard;
}

export type VisualCardShell = {
  card: HTMLDetailsElement;
  frame: HTMLDivElement;
  menu: HTMLDivElement;
  body: HTMLDivElement;
  source: HTMLDivElement;
  setMenuOpen: (next: boolean) => void;
  addMenuItem: (icon: "expand" | "shrink" | "download", label: string, onClick: () => void, disabled?: boolean) => HTMLButtonElement;
  cleanup: () => void;
};

export function createVisualCardShell(title: string, menuLabel: string): VisualCardShell {
  const card = document.createElement("details");
  card.className = styles.visual;
  card.open = true;

  const summary = document.createElement("summary");
  summary.className = styles.visualSummary;
  const label = document.createElement("span");
  label.textContent = title;
  const chevron = createVisualIcon("chevron", 14);
  chevron.classList.add(styles.visualChevron);
  summary.append(label, chevron);

  const frame = document.createElement("div");
  frame.className = styles.visualFrame;
  frame.tabIndex = 0;

  const menuAnchor = document.createElement("div");
  menuAnchor.className = styles.visualMenuAnchor;

  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = styles.visualMoreBtn;
  moreBtn.title = menuLabel;
  moreBtn.setAttribute("aria-label", menuLabel);
  moreBtn.setAttribute("aria-haspopup", "menu");
  moreBtn.setAttribute("aria-expanded", "false");
  moreBtn.append(createVisualIcon("more", 15));

  const menu = document.createElement("div");
  menu.className = styles.visualMenu;
  menu.setAttribute("role", "menu");
  menu.hidden = true;

  const setMenuOpen = (next: boolean) => {
    menu.hidden = !next;
    moreBtn.setAttribute("aria-expanded", String(next));
    if (next) {
      frame.dataset.menuOpen = "true";
      frame.dataset.engaged = "true";
    } else {
      delete frame.dataset.menuOpen;
    }
  };

  frame.addEventListener("click", () => {
    frame.dataset.engaged = "true";
  });
  frame.addEventListener("mouseleave", () => {
    if (menu.hidden) delete frame.dataset.engaged;
  });
  card.addEventListener("toggle", () => {
    if (!card.open) {
      setMenuOpen(false);
      delete frame.dataset.engaged;
    }
  });
  moreBtn.onclick = (event) => {
    event.stopPropagation();
    setMenuOpen(menu.hidden);
  };
  const onDocPointerDown = (event: PointerEvent) => {
    if (menu.hidden) return;
    if (!menuAnchor.contains(event.target as Node)) setMenuOpen(false);
  };
  const onDocKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !menu.hidden) setMenuOpen(false);
  };
  document.addEventListener("pointerdown", onDocPointerDown);
  document.addEventListener("keydown", onDocKeyDown);

  const zoom = document.createElement("button");
  zoom.type = "button";
  zoom.className = styles.visualMenuItem;
  zoom.setAttribute("role", "menuitem");
  const zoomLabel = document.createElement("span");
  zoomLabel.textContent = "Phóng to";
  zoom.append(createVisualIcon("expand", 14), zoomLabel);
  zoom.onclick = (event) => {
    event.stopPropagation();
    setMenuOpen(false);
    if (frame.matches(":fullscreen")) void document.exitFullscreen();
    else void frame.requestFullscreen();
  };
  frame.onfullscreenchange = () => {
    const full = frame.matches(":fullscreen");
    zoomLabel.textContent = full ? "Thu nhỏ" : "Phóng to";
    zoom.replaceChildren(createVisualIcon(full ? "shrink" : "expand", 14), zoomLabel);
  };

  menu.append(zoom);
  menuAnchor.append(moreBtn, menu);

  const body = document.createElement("div");
  body.className = styles.visualBody;

  const source = document.createElement("div");
  source.className = styles.visualSource;
  source.hidden = true;

  frame.append(menuAnchor, body, source);
  card.append(summary, frame);

  const addMenuItem = (icon: "expand" | "shrink" | "download", text: string, onClick: () => void, disabled = false) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = styles.visualMenuItem;
    item.setAttribute("role", "menuitem");
    item.disabled = disabled;
    item.append(createVisualIcon(icon, 14), document.createTextNode(text));
    item.onclick = (event) => {
      event.stopPropagation();
      setMenuOpen(false);
      onClick();
    };
    menu.append(item);
    return item;
  };

  return {
    card,
    frame,
    menu,
    body,
    source,
    setMenuOpen,
    addMenuItem,
    cleanup: () => {
      document.removeEventListener("pointerdown", onDocPointerDown);
      document.removeEventListener("keydown", onDocKeyDown);
    },
  };
}

function interactive(card: HTMLElement, canvas: HTMLCanvasElement, body: string, png: HTMLButtonElement, onFail: () => void) {
  const slider = document.createElement("input");
  slider.type = "range";
  slider.setAttribute("aria-label", "Thay đổi hình minh họa");
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const start = document.createElement("button");
  start.type = "button";
  start.textContent = "Chạy minh họa tương tác";
  card.append(start, status);
  let cancel = () => {};
  function draw() {
    cancel();
    status.textContent = "Đang vẽ…";
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.setAttribute("sandbox", "allow-scripts");
    const { port1, port2 } = new MessageChannel();
    const timer = window.setTimeout(fail, 3000);
    cancel = () => {
      clearTimeout(timer);
      port1.close();
      frame.remove();
    };
    function fail() {
      cancel();
      status.textContent = "Không vẽ được. Hãy kiểm tra mã bên dưới.";
      onFail();
    }
    port1.onmessage = ({ data }) => {
      if (!(data instanceof ImageBitmap) || data.width !== 1200 || data.height !== 720) return fail();
      canvas.getContext("2d")!.drawImage(data, 0, 0);
      data.close();
      canvas.hidden = png.disabled = false;
      status.textContent = "";
      cancel();
    };
    frame.onload = () => frame.contentWindow?.postMessage(drawingProgram(body, slider.valueAsNumber / 100), "*", [port2]);
    frame.srcdoc = runner;
    card.append(frame);
  }
  slider.onchange = draw;
  start.onclick = () => {
    canvas.width = 1200;
    canvas.height = 720;
    start.replaceWith(slider);
    draw();
  };
}

export function closedFencedBlocks(source: string, language: string): boolean[] {
  const states: boolean[] = [];
  let fenceChar = "";
  let fenceLen = 0;
  let active = -1;
  for (const line of source.split(/\r?\n/)) {
    if (!fenceChar) {
      const open = /^[ ]{0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
      if (!open) continue;
      const info = open[2].trim().split(/\s+/)[0] || "";
      if (open[1][0] === "`" && open[2].includes("`")) continue;
      fenceChar = open[1][0];
      fenceLen = open[1].length;
      if (info === language) {
        active = states.length;
        states.push(false);
      }
      continue;
    }
    const close = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
      if (active >= 0) states[active] = true;
      fenceChar = "";
      fenceLen = 0;
      active = -1;
    }
  }
  return states;
}

export function closedVisualBlocks(source: string): boolean[] {
  return closedFencedBlocks(source, "mutis-visual");
}

export function renderVisuals(root: HTMLElement, options?: { streaming?: boolean; closedBlocks?: boolean[] }) {
  const pending = new Map<Element, () => void>();
  const cleanups: Array<() => void> = [];
  const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries, self) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      self.unobserve(target);
      pending.get(target)?.();
      pending.delete(target);
    }
  });
  let visualIndex = 0;
  for (const code of root.querySelectorAll("pre > code.language-mutis-visual")) {
    const pre = code.parentElement!;
    const header = pre.previousElementSibling;
    const body = code.textContent?.trim() || "";
    if (!header?.classList.contains(styles.codeHeader)) continue;
    const isClosed = !options?.streaming || (options.closedBlocks?.[visualIndex] ?? true);
    visualIndex++;
    if (!isClosed) {
      pre.before(createPendingCard("Mutis-visual", "Đang vẽ hình minh họa…"));
      header.remove();
      pre.remove();
      continue;
    }
    const shell = createVisualCardShell("Mutis-visual", "Tùy chọn hình minh họa");
    cleanups.push(shell.cleanup);
    const { card, body: visualBody, source } = shell;

    const canvas = document.createElement("canvas");
    canvas.hidden = true;
    const png = shell.addMenuItem("download", "Tải PNG", () => {
      save(canvas.toDataURL(), "png");
    }, true);
    visualBody.append(canvas);

    if (/^\/\/ canvas\s/.test(body)) {
      interactive(visualBody, canvas, body, png, () => { source.hidden = false; });
    } else {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.alt = "Đang tải hình minh họa…";
      const download = shell.addMenuItem("download", "Tải SVG", () => {
        save(img.src, "svg");
      }, true);
      visualBody.append(img);
      const fail = () => {
        img.replaceWith("Không tải được hình minh họa. Bạn có thể xem mã bên dưới.");
        source.hidden = false;
      };
      img.onerror = fail;
      img.onload = () => { png.disabled = download.disabled = false; };
      png.onclick = (event) => {
        event.stopPropagation();
        shell.setMenuOpen(false);
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
        canvas.toBlob(blob => {
          if (!blob) return;
          const url = URL.createObjectURL(blob);
          save(url, "png");
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        });
        canvas.width = canvas.height = 0;
      };
      const show = () => loadVisual(body).then(result => {
        if (!card.isConnected) return;
        img.alt = result.title || "Hình minh họa";
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(result.svg);
      }).catch(fail);
      const cached = ready.get(body);
      if (cached) {
        img.loading = "eager";
        img.alt = cached.title || "Hình minh họa";
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(cached.svg);
        png.disabled = download.disabled = false;
      } else if (observer && !options?.streaming) {
        pending.set(img, show);
        observer.observe(img);
      } else {
        void show();
      }
    }
    pre.before(card);
    source.append(header, pre);
  }
  return () => {
    observer?.disconnect();
    for (const cleanup of cleanups) cleanup();
  };
}

type Visual = { title: string; svg: string };
export function dimensions(viewBox: string) {
  const values = viewBox.trim().split(/[\s,]+/).map(Number);
  const [, , w, h] = values;
  if (values.length !== 4 || !values.every(Number.isFinite) || w <= 0 || h <= 0) throw new Error("Invalid viewBox");
  const size = (n: number) => Math.max(1, Math.round(n / Math.max(w, h) * 2000));
  return [size(w), size(h)];
}

function prepare(body: string): Visual {
  if (body.length > 262144 || new TextEncoder().encode(body).length > 262144) throw new Error("SVG too large");
  const fragment = DOMPurify.sanitize(body, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: "svg g path circle ellipse rect line polygon polyline text tspan title desc defs marker lineargradient radialgradient stop clippath".split(" "),
    FORBID_ATTR: ["href", "xlink:href", "style", "xml:base", "src"],
    ALLOW_DATA_ATTR: false,
  });
  const svg = fragment.firstElementChild;
  if (svg?.localName !== "svg" || fragment.childElementCount !== 1) throw new Error("Invalid SVG");
  const [width, height] = dimensions(svg.getAttribute("viewBox") || "");
  let count = 0;
  function check(element: Element, depth: number) {
    if (++count > 4096 || depth > 48) throw new Error("SVG too complex");
    for (const attr of Array.from(element.attributes)) {
      if (/(url\s*\(|\\|\/\*)/i.test(attr.value) && !/^url\(#[\w-]+\)$/.test(attr.value)) element.removeAttributeNode(attr);
    }
    for (const child of element.children) check(child, depth + 1);
  }
  check(svg, 0);
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  return { title: svg.querySelector("title")?.textContent || "", svg: svg.outerHTML };
}

// Share sanitized drawings across chat re-renders.
const recent = new Map<string, Promise<Visual>>();
const ready = new Map<string, Visual>();
export function loadVisual(body: string): Promise<Visual> {
  const hit = recent.get(body);
  if (hit) return hit;
  const result = Promise.resolve().then(() => {
    const visual = prepare(body);
    ready.set(body, visual);
    return visual;
  })
    .catch(error => {
      if (recent.get(body) === result) recent.delete(body);
      ready.delete(body);
      throw error;
    });
  if (recent.size >= 12) {
    const oldest = recent.keys().next().value!;
    recent.delete(oldest);
    ready.delete(oldest);
  }
  recent.set(body, result);
  return result;
}
