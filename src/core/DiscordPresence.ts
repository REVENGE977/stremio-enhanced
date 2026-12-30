import type { Client as DiscordClient, StatusDisplayType } from '@xhayper/discord-rpc';
import type { ActivityType } from 'discord-api-types/v10';
import type { SetActivity } from '@xhayper/discord-rpc/dist/structures/ClientUser';
import { getLogger } from '../utils/logger';
import { DISCORD } from '../constants';

// The Discord libraries are slow to load and this file is loaded with every page, so they're only required
// once Discord RPC connects. Importing just their types costs nothing, so these values are written out here.
const ACTIVITY_PLAYING = 0 as ActivityType.Playing;
const ACTIVITY_WATCHING = 3 as ActivityType.Watching;
const STATUS_DISPLAY_DETAILS = 2 as StatusDisplayType.DETAILS;

class DiscordPresence {
    private static logger = getLogger("DiscordPresence");
    private static rpc: DiscordClient | null = null;
    private static enabled = false;
    private static ready = false;
    private static reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private static readyCallback: (() => void) | null = null;
    private static activityObserver: ((activity: SetActivity) => void) | null = null;

    public static onReady(cb: (() => void) | null): void {
        this.readyCallback = cb;
    }

    public static onActivity(cb: ((activity: SetActivity) => void) | null): void {
        this.activityObserver = cb;
    }

    public static start(): void {
        if (this.enabled) return;
        this.enabled = true;
        this.ready = false; 
        this.connect();
    }

    private static clearReconnectTimer(): void {
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
    }

    private static connect(): void {
        if (!this.enabled) return;
        this.clearReconnectTimer();

        if (this.rpc) {
            try {
                Promise.resolve(this.rpc.destroy()).catch(() => {});
            } catch {
                // Ignore teardown errors
            }
            this.rpc = null;
        }

        try {
            const { Client } = require('@xhayper/discord-rpc') as typeof import('@xhayper/discord-rpc');
            const client = new Client({ clientId: DISCORD.CLIENT_ID });
            this.rpc = client;
            let reconnectScheduled = false;
            const scheduleOnce = () => {
                if (this.rpc !== client || reconnectScheduled) return;
                reconnectScheduled = true;
                this.handleReconnect();
            };

            client.on('ready', () => {
                if (this.rpc !== client) return;
                this.ready = true;
                this.logger.info('Connected to DiscordRPC.');

                try {
                    this.readyCallback?.();
                } catch {
                    // Ignore callback errors
                }
            });

            client.on('disconnected', () => {
                if (this.rpc !== client) return;
                this.ready = false;
                this.logger.warn(`DiscordRPC Disconnected! Attempting to reconnect...`);
                scheduleOnce();
            });

            client.login().catch(() => {
                if (this.rpc !== client) return;
                this.logger.error("Failed to connect to DiscordRPC.");
                scheduleOnce();
            });
        } catch (error) {
            this.logger.error(`An unexpected error occurred: ${(error as Error).message}`);
            this.handleReconnect();
        }
    }

    private static handleReconnect(): void {
        if (!this.enabled) return;
        this.clearReconnectTimer();
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
        }, DISCORD.RECONNECT_INTERVAL);
    }

    public static stop(): void {
        if (!this.enabled) return;
        this.enabled = false;
        this.ready = false;
        this.clearReconnectTimer();

        if (this.rpc) {
            this.logger.info('Clearing DiscordRPC.');
            const oldRpc = this.rpc;
            this.rpc = null;
            Promise.resolve(oldRpc.user?.clearActivity())
                .catch(() => {})
                .finally(() => {
                    Promise.resolve(oldRpc.destroy()).catch(() => {});
                });
        }
    }

    public static setPlaying(
        details: string,
        state: string,
        startTimestamp: number,
        endTimestamp: number | undefined,
        imageKey: string | undefined
    ): void {
        this._updateActivity({
            details,
            state,
            startTimestamp,
            endTimestamp,
            largeImageKey: imageKey || DISCORD.DEFAULT_IMAGE,
            largeImageText: "Stremio Enhanced",
            smallImageKey: "play",
            smallImageText: "Playing..",
            instance: false,
            type: ACTIVITY_WATCHING,
            // Show the title (details) in the member list instead of the app name.
            statusDisplayType: STATUS_DISPLAY_DETAILS
        });
    }

    public static setPaused(details: string, state: string, imageKey: string | undefined): void {
        this._updateActivity({
            details,
            state,
            largeImageKey: imageKey || DISCORD.DEFAULT_IMAGE,
            largeImageText: "Stremio Enhanced",
            smallImageKey: "pause",
            smallImageText: "Paused",
            instance: false,
            type: ACTIVITY_WATCHING,
            // Show the title (details) in the member list instead of the app name.
            statusDisplayType: STATUS_DISPLAY_DETAILS
        });
    }

    public static setExploring(details: string, imageKey: string | undefined): void {
        this._updateActivity({
            details,
            state: 'Exploring',
            largeImageKey: imageKey || DISCORD.DEFAULT_IMAGE,
            largeImageText: "Stremio Enhanced",
            smallImageKey: "menuburger",
            smallImageText: "Main Menu",
            instance: false,
            type: ACTIVITY_PLAYING
        });
    }

    public static setMainMenu(menuName: string): void {
        this._updateActivity({
            details: menuName,
            largeImageKey: DISCORD.DEFAULT_IMAGE,
            largeImageText: "Stremio Enhanced",
            smallImageKey: "menuburger",
            smallImageText: "Main Menu",
            instance: false,
            type: ACTIVITY_PLAYING
        });
    }

    private static _updateActivity(newActivity: SetActivity): void {
        if (this.activityObserver) {
            try {
                this.activityObserver(newActivity);
            } catch {
                // Ignore test observer errors
            }
        }
        if (!this.rpc || !this.enabled) return;
        if (!this.ready) return;

        this.rpc.user?.setActivity(newActivity).catch((error) => {
            this.logger.error(`Failed to set Discord activity: ${(error as Error).message}`);
        });
    }
}

export default DiscordPresence;
