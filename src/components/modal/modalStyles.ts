export const MODAL_STYLE_ID = "enhanced-modal-styles";

export const MODAL_STYLES = `
.enhanced-modal-backdrop {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100vh;
    z-index: 999999;
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 20px;
    background-color: rgba(0, 0, 0, 0.72);
    backdrop-filter: blur(4px);
    box-sizing: border-box;
}
.enhanced-modal-dialog {
    position: relative;
    width: 92%;
    max-width: 580px;
    max-height: 85vh;
    display: flex;
    flex-direction: column;
    background: var(--modal-background-color, #16152b);
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    border-radius: var(--border-radius, 0.75rem);
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.72);
    overflow: hidden;
    box-sizing: border-box;
}
.enhanced-modal-dialog.size-lg {
    max-width: 920px;
}
.enhanced-modal-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    padding: 20px 24px 14px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    flex-shrink: 0;
    box-sizing: border-box;
}
.enhanced-modal-heading {
    flex: 1;
    min-width: 0;
}
.enhanced-modal-title {
    font-size: 1.25rem;
    font-weight: 700;
    line-height: 1.3;
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    word-break: break-word;
}
.enhanced-modal-subtitle {
    margin-top: 6px;
    font-size: 0.92rem;
    line-height: 1.45;
    color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.65));
    white-space: pre-wrap;
    word-break: break-word;
}
.enhanced-modal-close {
    flex: none;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: none;
    background: rgba(255, 255, 255, 0.08);
    color: var(--foreground-color-primary, #fff);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 0.15s ease;
}
.enhanced-modal-close:hover {
    background: rgba(255, 255, 255, 0.16);
}
.enhanced-modal-close:focus-visible {
    outline: 2px solid var(--accent-color, var(--primary-accent-color, #7b5bf5));
    outline-offset: 2px;
}
.enhanced-modal-close svg {
    width: 16px;
    height: 16px;
    fill: currentColor;
}
.enhanced-modal-body {
    flex: 1 1 auto;
    min-height: 0;
    padding: 18px 24px;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    font-size: 0.95rem;
    line-height: 1.55;
    color: rgba(255, 255, 255, 0.86);
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.35) rgba(0, 0, 0, 0.2);
    outline: none;
    box-sizing: border-box;
    user-select: text;
    -webkit-user-select: text;
}
.enhanced-modal-body::-webkit-scrollbar {
    width: 8px;
}
.enhanced-modal-body::-webkit-scrollbar-track {
    background: rgba(0, 0, 0, 0.25);
    border-radius: 4px;
}
.enhanced-modal-body::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.35);
    border-radius: 4px;
}
.enhanced-modal-body::-webkit-scrollbar-thumb:hover {
    background: rgba(255, 255, 255, 0.58);
}
.enhanced-modal-footer {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    padding: 14px 24px 18px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(0, 0, 0, 0.22);
    flex-shrink: 0;
    box-sizing: border-box;
}
.enhanced-modal-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 84px;
    padding: 10px 20px;
    border-radius: 0.45rem;
    border: none;
    font-size: 0.92rem;
    font-weight: 600;
    cursor: pointer;
    user-select: none;
    transition: filter 0.15s ease, background-color 0.15s ease;
    box-sizing: border-box;
}
.enhanced-modal-btn:focus-visible {
    outline: 2px solid var(--accent-color, var(--primary-accent-color, #7b5bf5));
    outline-offset: 2px;
}
.enhanced-modal-btn.variant-primary {
    background-color: var(--accent-color, var(--primary-accent-color, #735bf2));
    color: #fff;
}
.enhanced-modal-btn.variant-primary:hover {
    filter: brightness(1.1);
}
.enhanced-modal-btn.variant-danger {
    background-color: var(--danger-color, #dc2626);
    color: #fff;
}
.enhanced-modal-btn.variant-danger:hover {
    filter: brightness(1.1);
}
.enhanced-modal-btn.variant-secondary {
    background-color: rgba(255, 255, 255, 0.1);
    color: rgba(255, 255, 255, 0.85);
}
.enhanced-modal-btn.variant-secondary:hover {
    background-color: rgba(255, 255, 255, 0.17);
    color: #fff;
}
.enhanced-rich-html ul,
.enhanced-rich-html ol,
.enhanced-rich-html li { overflow: visible; }
.enhanced-rich-html ul { list-style: disc outside; }
.enhanced-rich-html ol { list-style: decimal outside; }
.enhanced-rich-html li { display: list-item; list-style: inherit; }
.enhanced-modal-body .enhanced-markdown {
    font-size: 0.93rem;
    line-height: 1.6;
    color: #d4d4d8;
    overflow: visible;
}
.enhanced-modal-body .enhanced-markdown > :first-child { margin-top: 0; }
.enhanced-modal-body .enhanced-markdown > :last-child { margin-bottom: 0; }
.enhanced-modal-body .enhanced-markdown h1,
.enhanced-modal-body .enhanced-markdown h2,
.enhanced-modal-body .enhanced-markdown h3,
.enhanced-modal-body .enhanced-markdown h4,
.enhanced-modal-body .enhanced-markdown h5,
.enhanced-modal-body .enhanced-markdown h6 {
    color: #fff;
    font-weight: 700;
    line-height: 1.3;
    margin: 14px 0 6px;
    overflow: visible;
}
.enhanced-modal-body .enhanced-markdown h1 { font-size: 1.25rem; border-bottom: 1px solid rgba(255, 255, 255, 0.1); padding-bottom: 4px; }
.enhanced-modal-body .enhanced-markdown h2 { font-size: 1.1rem; border-bottom: 1px solid rgba(255, 255, 255, 0.08); padding-bottom: 3px; }
.enhanced-modal-body .enhanced-markdown h3 { font-size: 1rem; }
.enhanced-modal-body .enhanced-markdown h4 { font-size: 0.94rem; }
.enhanced-modal-body .enhanced-markdown p { margin: 6px 0; overflow: visible; }
.enhanced-modal-body .enhanced-markdown ul,
.enhanced-modal-body .enhanced-markdown ol {
    display: block;
    overflow: visible;
    margin: 6px 0 10px 0;
    padding: 0 0 0 1.5rem;
}
.enhanced-modal-body .enhanced-markdown ul { list-style: disc outside; }
.enhanced-modal-body .enhanced-markdown ol { list-style: decimal outside; }
.enhanced-modal-body .enhanced-markdown li {
    display: list-item;
    overflow: visible;
    list-style: inherit;
    margin: 4px 0;
    color: #e4e4e7;
}
.enhanced-modal-body .enhanced-markdown li::marker { color: rgba(255, 255, 255, 0.72); }
.enhanced-modal-body .enhanced-markdown li > ul { list-style-type: circle; margin: 3px 0; }
.enhanced-modal-body .enhanced-markdown li > ol { margin: 3px 0; }
.enhanced-modal-body .enhanced-markdown a { color: #a78bfa; text-decoration: underline; }
.enhanced-modal-body .enhanced-markdown code {
    background: rgba(255, 255, 255, 0.1);
    padding: 1px 5px;
    border-radius: 4px;
    font-size: 0.86em;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
.enhanced-modal-body .enhanced-markdown pre {
    background: rgba(0, 0, 0, 0.4);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 6px;
    padding: 10px 12px;
    overflow-x: auto;
    white-space: pre;
    margin: 8px 0;
}
.enhanced-modal-body .enhanced-markdown pre code {
    background: transparent;
    padding: 0;
    font-size: 0.85rem;
}
.enhanced-modal-body .enhanced-markdown details {
    margin: 8px 0;
    padding: 8px 12px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 6px;
}
.enhanced-modal-body .enhanced-markdown summary {
    cursor: pointer;
    font-weight: 600;
    color: #fff;
}
.enhanced-modal-body .enhanced-markdown summary { list-style: none; }
.enhanced-modal-body .enhanced-markdown summary::before { content: "\\25B8"; display: inline-block; width: 1.1em; transition: transform 0.15s ease; transform-origin: 0.3em 55%; }
.enhanced-modal-body .enhanced-markdown details[open] > summary::before { transform: rotate(90deg); }
.enhanced-modal-body .enhanced-markdown blockquote {
    margin: 8px 0;
    padding: 4px 12px;
    border-left: 3px solid rgba(167, 139, 250, 0.65);
    color: rgba(255, 255, 255, 0.72);
    background: rgba(255, 255, 255, 0.03);
    border-radius: 0 4px 4px 0;
}
.enhanced-modal-body .enhanced-markdown hr {
    border: none;
    border-top: 1px solid rgba(255, 255, 255, 0.12);
    margin: 12px 0;
}
.enhanced-modal-body .enhanced-markdown table {
    width: 100%;
    border-collapse: collapse;
    margin: 8px 0;
    font-size: 0.88rem;
}
.enhanced-modal-body .enhanced-markdown th,
.enhanced-modal-body .enhanced-markdown td {
    border: 1px solid rgba(255, 255, 255, 0.12);
    padding: 6px 10px;
    text-align: left;
}
.enhanced-modal-body .enhanced-markdown th {
    background: rgba(255, 255, 255, 0.06);
    color: #fff;
    font-weight: 600;
}
.enhanced-modal-body .enhanced-markdown img {
    max-width: 100%;
    height: auto;
    border-radius: 6px;
    margin: 6px 0;
}
`;

export function injectModalStyles(): void {
    if (document.getElementById(MODAL_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = MODAL_STYLE_ID;
    style.textContent = MODAL_STYLES;
    document.head.appendChild(style);
}
