// single tooltip element shared by every chart

let element = null;

function ensureElement() {
    if (!element) {
        element = document.createElement("div");
        element.className = "chart-tooltip";
        document.body.appendChild(element);
    }
    return element;
}

document.addEventListener("pointerdown", event => {
    if (event.pointerType !== "mouse" && element && !event.target.closest("svg")) element.style.opacity = "0";
});

window.addEventListener("scroll", () => {
    if (element && element.style.opacity !== "0") {
        element.style.opacity = "0";
    }
}, { passive: true, capture: true });

export const tooltip = {
    show(html, event) {
        const el = ensureElement();
        el.innerHTML = html;
        el.style.opacity = "1";
        this.move(event);
    },
    move(event) {
        const el = ensureElement();
        const margin = 12;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const isSmallOrTouch = vw <= 768
            || (event.pointerType && event.pointerType !== "mouse")
            || !window.matchMedia("(hover: hover)").matches;

        let x, y;

        if (isSmallOrTouch) {
            x = event.clientX - el.offsetWidth / 2;
            y = event.clientY - el.offsetHeight - 24;

            if (y < margin) {
                y = event.clientY + 28;
            }
        } else {
            x = event.clientX + margin;
            y = event.clientY + margin;

            if (x + el.offsetWidth + margin > vw) {
                x = event.clientX - el.offsetWidth - margin;
            }
            if (y + el.offsetHeight + margin > vh) {
                y = event.clientY - el.offsetHeight - margin;
            }
        }

        x = Math.max(margin, Math.min(x, vw - el.offsetWidth - margin));
        y = Math.max(margin, Math.min(y, vh - el.offsetHeight - margin));

        el.style.transform = `translate(${x}px, ${y}px)`;
    },
    hide() {
        if (element) element.style.opacity = "0";
    },
};

export const escapeHtml = text => String(text).replace(/[&<>"']/g,
    char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));

// percentages follow the ui language (40,6% in portuguese)
export { formatPercent } from "../i18n.js";
