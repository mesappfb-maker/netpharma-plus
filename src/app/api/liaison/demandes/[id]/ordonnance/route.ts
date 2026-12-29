import { NextResponse } from "next/server";
import { isLiaisonAuthorized } from "@/lib/site/liaison";
import { decodeDataUrl } from "@/lib/site/requests";
import { getPrescriptionPhoto } from "@/lib/site/store";

export const dynamic = "force-dynamic";

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!(await isLiaisonAuthorized(request.headers))) {
    return new NextResponse("Non autorisé.", {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const { id } = await context.params;
  if (!/^[a-f0-9]{8,32}$/.test(id)) {
    return new NextResponse("Introuvable.", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const dataUrl = await getPrescriptionPhoto(id);
  const decoded = dataUrl ? decodeDataUrl(dataUrl) : null;
  if (!decoded) {
    return new NextResponse("Introuvable.", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const extension = EXTENSIONS[decoded.mimeType] ?? "jpg";
  return new NextResponse(new Uint8Array(decoded.bytes), {
    status: 200,
    headers: {
      "Content-Type": decoded.mimeType,
      "Content-Length": String(decoded.bytes.byteLength),
      "Cache-Control": "private, no-store, max-age=0",
      "Content-Disposition": `inline; filename="ordonnance-${id}.${extension}"`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    },
  });
}
