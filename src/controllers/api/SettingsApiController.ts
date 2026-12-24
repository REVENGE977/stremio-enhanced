import { ipcMain } from 'electron';
import PluginOption from '../../interfaces/PluginSettingSchema';
import { ENHANCED_API, FILE_EXTENSIONS } from '../../constants';
import Properties from '../../core/Properties';
import logger from '../../utils/logger';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { relative, resolve, isAbsolute } from 'path';

const registeredPluginSchemas: Record<string, PluginOption[]> = Object.create(null);

const FORBIDDEN_SETTING_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeSettingKey(key: unknown): key is string {
    return typeof key === 'string' && key.length > 0 && !FORBIDDEN_SETTING_KEYS.has(key);
}

function resolveSafePluginPath(pluginFileName: unknown, ext: string): string | null {
    if (typeof pluginFileName !== 'string' || pluginFileName.length === 0) return null;
    if (pluginFileName.includes('\0') || pluginFileName.includes('/') || pluginFileName.includes('\\') || pluginFileName.includes('..')) {
        return null;
    }
    const base = resolve(Properties.pluginsPath);
    const candidate = resolve(base, `${pluginFileName}${ext}`);
    const rel = relative(base, candidate);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
    return candidate;
}

function readPluginConfig(configPath: string): Record<string, unknown> {
    if (!existsSync(configPath)) return {};
    try {
        const raw = readFileSync(configPath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
        return {};
    } catch (err) {
        logger.warn(`Failed to parse plugin config ${configPath}: ${err}`);
        return {};
    }
}

export function setupPluginSettingsAPI() {
    ipcMain.handle(ENHANCED_API.GET_SETTING, (_, pluginFileName, key) => {
        if (!isSafeSettingKey(key)) return null;
        const configPath = resolveSafePluginPath(pluginFileName, FILE_EXTENSIONS.PLUGIN_CONFIG);
        if (!configPath) {
            return Promise.reject(new Error('Invalid plugin file name.'));
        }
        const jsonConfig = readPluginConfig(configPath);
        return Object.prototype.hasOwnProperty.call(jsonConfig, key) ? jsonConfig[key] : null;
    });

    ipcMain.handle(ENHANCED_API.GET_SETTINGS, (_, pluginFileName) => {
        const configPath = resolveSafePluginPath(pluginFileName, FILE_EXTENSIONS.PLUGIN_CONFIG);
        if (!configPath) {
            return Promise.reject(new Error('Invalid plugin file name.'));
        }
        return readPluginConfig(configPath);
    });

    ipcMain.handle(ENHANCED_API.SAVE_SETTING, (event, pluginFileName, key, value) => {
        if (typeof pluginFileName !== 'string' || !isSafeSettingKey(key)) return false;
        const configPath = resolveSafePluginPath(pluginFileName, FILE_EXTENSIONS.PLUGIN_CONFIG);
        if (!configPath) return false;

        const jsonConfig = readPluginConfig(configPath);
        jsonConfig[key] = value;

        try {
            writeFileSync(configPath, JSON.stringify(jsonConfig, null, 2));
        } catch (err) {
            logger.error(`Failed to save plugin config ${configPath}: ${err}`);
            return false;
        }

        const channel = `${ENHANCED_API.ON_SETTINGS_SAVED}:${pluginFileName}`;
        event.sender.send(channel, jsonConfig);

        return true;
    });

    ipcMain.handle(ENHANCED_API.REGISTER_SETTINGS, (_, pluginFileName, pluginSchema) => {
        if (typeof pluginFileName !== 'string' || !Array.isArray(pluginSchema)) {
            logger.error("Invalid plugin options schema received. Expected an array of options.");
            return Promise.reject(new Error("Invalid plugin options schema. Ensure it follows the correct structure."));
        }
        const pluginPath = resolveSafePluginPath(pluginFileName, FILE_EXTENSIONS.PLUGIN);
        const configPath = resolveSafePluginPath(pluginFileName, FILE_EXTENSIONS.PLUGIN_CONFIG);
        if (!pluginPath || !configPath) {
            logger.error(`Invalid plugin file name received: ${pluginFileName}`);
            return Promise.reject(new Error("Invalid plugin file name."));
        }

        let pluginFile = existsSync(pluginPath);
        if(!pluginFile) {
            logger.error(`Plugin file not found for registering options: ${pluginFileName}${FILE_EXTENSIONS.PLUGIN}`);
            return Promise.reject(new Error("Plugin file not found."));
        }

        let configFileExists = existsSync(configPath);
        if(!configFileExists) {
            logger.info(`No config found for plugin ${pluginFileName}. Creating new config file.`);
            try {
                writeFileSync(configPath, JSON.stringify({}));
            } catch (err) {
                logger.error(`Failed to create config file for ${pluginFileName}: ${err}`);
                return Promise.reject(new Error("Failed to create plugin config file."));
            }
        }
        
        if(registeredPluginSchemas[pluginFileName]) {
            return Promise.reject(`Plugin ${pluginFileName} already has a settings schema registered!`);
        }

        registeredPluginSchemas[pluginFileName] = pluginSchema;
        logger.info(`Registered options for plugin ${pluginFileName}: ${JSON.stringify(pluginSchema)}`);
        
        return true;
    });

    ipcMain.handle(ENHANCED_API.CLEAR_REGISTERED_SETTINGS, (_, pluginFileName) => {
        if (!resolveSafePluginPath(pluginFileName, FILE_EXTENSIONS.PLUGIN)) {
            return false;
        }
        if(registeredPluginSchemas[pluginFileName]) {
            delete registeredPluginSchemas[pluginFileName];
            return true;
        }

        return false;
    });

    ipcMain.handle(ENHANCED_API.GET_REGISTERED_SETTINGS, (_, pluginFileName) => {
        if (!resolveSafePluginPath(pluginFileName, FILE_EXTENSIONS.PLUGIN)) {
            logger.error("Invalid plugin file name received for getting options.");
            return Promise.reject("Invalid plugin file name.");
        }
        
        return registeredPluginSchemas[pluginFileName] || null;
    });
}