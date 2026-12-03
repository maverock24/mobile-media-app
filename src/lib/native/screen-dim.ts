import { registerPlugin } from '@capacitor/core';

export interface ScreenDimPlugin {
	enable(options: { delayMs: number }): Promise<void>;
	disable(): Promise<void>;
	isEnabled(): Promise<{ enabled: boolean }>;
	reportFullyDrawn(): Promise<void>;
	/** Restart the inactivity countdown (and restore brightness if dimmed). */
	notifyActivity(): Promise<void>;
}

export const ScreenDim = registerPlugin<ScreenDimPlugin>('ScreenDim');
