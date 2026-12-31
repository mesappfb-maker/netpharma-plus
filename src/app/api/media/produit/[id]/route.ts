import { decodeDataUrl } from "@/lib/site/requests";
import { readProductImage } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const stored = await readProductImage(id);
  const decoded = stored ? decodeDataUrl(stored.dataUrl) : null;
  if (!decoded) {
    return new Response("Visuel introuvable.", {
      status: 404,
      headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  }
  return new Response(decoded.bytes.slice().buffer as ArrayBuffer, {
    status: 200,
    headers: {
      "Content-Type": decoded.mimeType,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
