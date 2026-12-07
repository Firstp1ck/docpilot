import type { SuperDocRef } from "@superdoc/react";

const DOCX =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export function docxFile(
  bytes: Uint8Array | Blob,
  name = "document.docx",
): File {
  return new File([bytes instanceof Blob ? bytes : (bytes as BlobPart)], name, {
    type: DOCX,
  });
}

/** Export the live engine, including unsaved input; this does not confirm disk storage. */
export async function exportDocx(ref: SuperDocRef): Promise<Uint8Array> {
  const instance = ref.getInstance();
  if (!instance) throw new Error("The editor is still opening the document.");
  const result = await instance.export({ triggerDownload: false });
  if (!(result instanceof Blob))
    throw new Error("SuperDoc did not return a DOCX Blob.");
  return new Uint8Array(await result.arrayBuffer());
}
