import { NextResponse } from "next/server";
import { ensureVapidKeys } from "@/lib/site/notify";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const vapid = await ensureVapidKeys();
    return NextResponse.json(
      { publicKey: vapid.publicKey },
      { headers: { "Cache-Control": "public, max-age=300" } }
    );
  } catch {
    return NextResponse.json(
      { error: "Notifications indisponibles pour le moment." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
