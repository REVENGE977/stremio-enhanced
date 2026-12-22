import TemplateCache from '../../utils/templateCache';
import { MetaData } from '../../interfaces/MetaData';
import Helpers from '../../utils/Helpers';

export function getPluginItemTemplate(
    filename: string, 
    metaData: MetaData,
    checked: boolean
): string {
    let template = TemplateCache.load(__dirname, 'plugin-item');
    
    // Replace metadata placeholders
    const metaKeys = ['name', 'description', 'author', 'version'] as const;
    metaKeys.forEach(key => {
        const regex = new RegExp(`{{\\s*${key}\\s*}}`, 'g');
        const escaped = Helpers.escapeHtml(metaData[key] || '');
        template = template.replace(regex, () => escaped);
    });

    const escapedFileName = Helpers.escapeHtml(filename);
    return template
        .replace("{{ checked }}", () => checked ? "checked" : "")
        .replace(/\{\{\s*fileName\s*\}\}/g, () => escapedFileName);
}
