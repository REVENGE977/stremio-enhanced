const SAMPLE_RATE = 8000;
const HEADER_SIZE = 44;
const SILENCE = 0x80; // Middle value of unsigned 8-bit PCM

/** Creates a silent mono 8-bit WAV file of the given length. */
export function createSilentWav(seconds: number): Uint8Array<ArrayBuffer> {
    const dataSize = SAMPLE_RATE * seconds;
    const wav = new Uint8Array(HEADER_SIZE + dataSize).fill(SILENCE, HEADER_SIZE);
    const view = new DataView(wav.buffer);
    const writeText = (offset: number, text: string) => {
        for (let i = 0; i < text.length; i++) wav[offset + i] = text.charCodeAt(i);
    };

    writeText(0, "RIFF");
    view.setUint32(4, HEADER_SIZE - 8 + dataSize, true);
    writeText(8, "WAVEfmt ");
    view.setUint32(16, 16, true); // Format chunk size
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, SAMPLE_RATE, true);
    view.setUint32(28, SAMPLE_RATE, true); // Bytes per second
    view.setUint16(32, 1, true); // Bytes per sample
    view.setUint16(34, 8, true); // Bits per sample
    writeText(36, "data");
    view.setUint32(40, dataSize, true);
    return wav;
}
