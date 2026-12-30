export const MARK_CLASS = "enhanced-download-mark";

const svgMask = (path: string) =>
    `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${path}"/></svg>`)}")`;
const ARROW = svgMask("M10.6 6h2.8v5.2h3.1L12 15.9l-4.5-4.7h3.1zM7.6 16.7h8.8v1.7H7.6z");
const STOP = svgMask("M8 8h8v8H8z");
const RESUME = svgMask("M9.3 7.2v9.6l7.4-4.8z");
const SOLID_WITH_ARROW = svgMask("M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24zM10.4 5h3.2v5.8h3.6L12 16.2l-5.2-5.4h3.6zM6.8 17.2h10.4v1.9H6.8z")
    .replace("%3Cpath", "%3Cpath%20fill-rule%3D%22evenodd%22");

// A download arrow in a ring that fills up, like in browsers, and a solid one when it's done.
export const MARK_STYLES = `
@property --enhanced-download-percent {
    syntax: "<percentage>";
    inherits: true;
    initial-value: 0%;
}
.${MARK_CLASS} {
    --enhanced-download-color: #fcc419;
    --enhanced-download-icon: ${ARROW};
    position: relative;
    flex: none;
    width: 1.375rem;
    height: 1.375rem;
    transition: --enhanced-download-percent 0.5s linear;
}
.${MARK_CLASS}[data-state="paused"] { --enhanced-download-color: #adb5bd; }
.${MARK_CLASS}[data-state="downloading"]:hover { --enhanced-download-icon: ${STOP}; }
.${MARK_CLASS}[data-state="paused"]:hover { --enhanced-download-icon: ${RESUME}; }
.${MARK_CLASS}:not([data-state="downloaded"]) { cursor: pointer; }
/* Easier to hit than the icon alone */
.${MARK_CLASS}:not([data-state="downloaded"])::before {
    content: "";
    position: absolute;
    inset: -0.35rem;
}
.${MARK_CLASS}::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background:
        radial-gradient(closest-side, var(--enhanced-download-color) 72%, transparent 0),
        conic-gradient(var(--enhanced-download-color) var(--enhanced-download-percent), rgba(255, 255, 255, 0.22) 0);
    mask: var(--enhanced-download-icon) center / 100% 100% no-repeat, radial-gradient(closest-side, transparent 80%, #000 84%);
}
.${MARK_CLASS}[data-state="downloaded"]::after {
    background: #51cf66;
    mask: ${SOLID_WITH_ARROW} center / 100% 100% no-repeat;
}`;
