import { closeSync, openSync, readFileSync, readSync } from "fs";
import {
    MetaData,
    MetadataKey,
    REQUIRED_METADATA_KEYS,
    ALL_METADATA_KEYS,
} from "../interfaces/MetaData";
import logger from "./logger";

const HEADER_READ_BYTES = 8192;
const headerScratch = Buffer.allocUnsafe(HEADER_READ_BYTES);

class ExtractMetaData {
    /**
     * Parse metadata from a comment block in the format:
     * /** @key value *\/
    */
    private static parseMetadataFromContent(content: string): MetaData | null {
        const blockMatch = content.match(/\/\*\*([\s\S]*?)\*\//);
        if (!blockMatch) return null;

        const result: Partial<MetaData> = {};
        const tagRegex = /@(\w+)\s+([^\n\r]+)/g;

        for (const [, rawKey, rawValue] of blockMatch[1].matchAll(tagRegex)) {
            if (!ALL_METADATA_KEYS.includes(rawKey as MetadataKey)) continue;

            const key = rawKey as MetadataKey;
            if (result[key] !== undefined) continue;

            const cleanValue = rawValue.trim();

            if (key === "requirements") {
                try {
                    const parsed = JSON.parse(cleanValue);
                    result[key] = Array.isArray(parsed) ? parsed : [];
                } catch {
                    result[key] = cleanValue
                        .replace(/[\[\]]/g, '')
                        .split(',')
                        .map(s => s.trim().replace(/['"]/g, '')) 
                        .filter(Boolean);
                }
            } else {
                (result as any)[key] = cleanValue;
            }
        }

        for (const key of REQUIRED_METADATA_KEYS) {
            if (!result[key]) return null;
        }

        return result as MetaData;
    }

    public static extractMetadataFromFile(filePath: string): MetaData | null {
        try {
            let fileContent: string;
            const fd = openSync(filePath, 'r');
            let bytesRead = 0;
            try {
                bytesRead = readSync(fd, headerScratch, 0, HEADER_READ_BYTES, 0);
            } finally {
                closeSync(fd);
            }

            const head = headerScratch.toString('utf8', 0, bytesRead);
            if (bytesRead < HEADER_READ_BYTES || head.includes('*/')) {
                fileContent = head;
            } else {
                fileContent = readFileSync(filePath, 'utf8');
            }

            const metadata = this.parseMetadataFromContent(fileContent);
            
            if (!metadata) {
                logger.error('Metadata comments not found in the file: ' + filePath);
            }
            
            return metadata;
        } catch (error) {
            logger.error('Error reading the file: ' + (error as Error).message);
            return null;
        }
    }

    public static extractMetadataFromText(textContent: string): MetaData | null {
        const metadata = this.parseMetadataFromContent(textContent);
        if (!metadata) return null;
        
        return metadata;
    }
}

export default ExtractMetaData;