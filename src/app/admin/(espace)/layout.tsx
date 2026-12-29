import type { ReactNode } from "react";
import { BrandLockup } from "@/components/Brand";
import { ExternalIcon, LogOutIcon } from "@/components/icons";
import { requireAdminPage } from "@/lib/site/auth";
import { readSiteData } from "@/lib/site/store";
import { logoutAction } from "../actions";
import { AdminNav } from "../_components/AdminNav";
import { AdminNotifier } from "../_components/AdminNotifier";

export const dynamic = "force-dynamic";

export default async function AdminEspaceLayout({ children }: { children: ReactNode }) {
  await requireAdminPage();
  const data = await readSiteData();

  return (
    <div className="admin-shell">
      <aside className="admin-side">
        <div className="admin-side__brand">
          <BrandLockup
            pharmacyName={data.settings.pharmacyName}
            baseline={data.settings.baseline}
            className="brand-lockup--compact"
          />
          <span className="admin-side__role">Espace de gestion</span>
        </div>
        <AdminNav />
        <div className="admin-side__foot">
          <a href="/" target="_blank" rel="noopener noreferrer" className="admin-side__link">
            <ExternalIcon width={16} height={16} />
            Voir le site
          </a>
          <form action={logoutAction}>
            <button type="submit" className="admin-side__link admin-side__link--btn">
              <LogOutIcon width={16} height={16} />
              Se déconnecter
            </button>
          </form>
        </div>
      </aside>
      <main className="admin-main">{children}</main>
      <AdminNotifier />
    </div>
  );
}
