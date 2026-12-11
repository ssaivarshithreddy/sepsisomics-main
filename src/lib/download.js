import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";

/**
 * Download or share a text/CSV file reliably across both Web browsers and Capacitor Android APK.
 */
export async function downloadTextFile(filename, content, mimeType = "text/csv;charset=utf-8") {
  if (Capacitor.isNativePlatform()) {
    try {
      const cacheResult = await Filesystem.writeFile({
        path: filename,
        data: content,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      });

      await Share.share({
        title: filename,
        text: `SepsiOmics clinical file: ${filename}`,
        url: cacheResult.uri,
        dialogTitle: "Save or Share File",
      });

      return { ok: true, mode: "native", message: `Prepared ${filename} for saving/sharing.` };
    } catch (shareErr) {
      // If user dismissed share sheet or share failed, try writing to Documents
      try {
        await Filesystem.writeFile({
          path: filename,
          data: content,
          directory: Directory.Documents,
          encoding: Encoding.UTF8,
        });
        return {
          ok: true,
          mode: "native",
          message: `Saved ${filename} to your device Documents folder.`,
        };
      } catch (fsErr) {
        console.error("Native file save failed:", shareErr, fsErr);
        throw new Error("Unable to save file on this device.");
      }
    }
  }

  // Standard Web browser download
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return { ok: true, mode: "web", message: `Downloaded ${filename}.` };
}
