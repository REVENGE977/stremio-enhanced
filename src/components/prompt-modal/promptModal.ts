import TemplateCache from '../../utils/templateCache';
import Helpers from '../../utils/Helpers';

export function getPromptModalTemplate(
    promptId: string, 
    title: string,
    message: string,
    defaultValue?: string
): string {
    const modalId = `prompt-modal-${Helpers.escapeHtml(promptId)}`;
    const escapedTitle = Helpers.escapeHtml(title);
    const escapedMessage = Helpers.escapeHtml(message);
    const escapedDefault = Helpers.escapeHtml(defaultValue ?? "");

    const html = TemplateCache.load(__dirname, 'prompt-modal')
        .replace(/\{\{\s*modalId\s*\}\}/g, () => modalId)
        .replace(/\{\{\s*title\s*\}\}/g, () => escapedTitle)
        .replace(/\{\{\s*message\s*\}\}/g, () => escapedMessage)
        .replace(/\{\{\s*defaultValue\s*\}\}/g, () => escapedDefault);

    return html;
}
