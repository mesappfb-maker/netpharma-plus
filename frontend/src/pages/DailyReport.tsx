import type { ReactNode } from 'react'
import { useState } from 'react'
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorState,
  Icon,
  Input,
  Select,
  Skeleton,
  Stat,
  Table,
  cx,
  icons,
} from '../components/ui'
import type { Column } from '../components/ui'
import { Money } from '../components/Money'
import { useApp } from '../components/AppShell'
import { reports } from '../api/resources'
import { useAsync } from '../api/useAsync'
import type { DailyReport as Report, ReportStockNegative } from '../api/types'
import { FixNegativeStockModal } from '../components/FixNegativeStockModal'
import { num, plural, qtyOf } from '../lib/format'

const MOIS_FRANCAIS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
]

/** Date locale du poste au format AAAA-MM-JJ (le magasin et la caisse partagent le même jour). */
function isoAujourdhui() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** « 2026-12-26 » → « 26 décembre 2026 », tel qu'il s'écrit sur le carnet du gérant. */
function jourLisible(iso: string) {
  const jour = new Date(`${iso}T12:00:00`)
  if (Number.isNaN(jour.getTime())) return iso || '—'
  return `${jour.getDate()} ${MOIS_FRANCAIS[jour.getMonth()]} ${jour.getFullYear()}`
}

/** Décale une date ISO d'un nombre de jours (boutons de navigation rapide). */
function decalerJour(iso: string, delta: number) {
  const jour = new Date(`${iso}T12:00:00`)
  if (Number.isNaN(jour.getTime())) return iso
  jour.setDate(jour.getDate() + delta)
  return `${jour.getFullYear()}-${String(jour.getMonth() + 1).padStart(2, '0')}-${String(jour.getDate()).padStart(2, '0')}`
}

/**
 * Le moteur renvoie l'analyse déjà rédigée en texte brut (montants en FC).
 * On la réécrit ici à partir des chiffres du jour, avec les montants composés au format Excel
 * et dans la devise d'affichage choisie.
 */
function phrasesJour(data: Report): ReactNode[] {
  const v = data.ventes
  const r = data.resultat
  const s = data.stock
  const d = data.depenses
  const estJour = data.periode.debut === data.periode.fin
  const jour = estJour
    ? `le ${jourLisible(data.periode.debut)}`
    : `du ${jourLisible(data.periode.debut)} au ${jourLisible(data.periode.fin)}`
  const debutStock = estJour ? 'de la journée' : 'de la période'
  const finStock = estJour ? 'de la journée' : 'de la période'
  const montant = (value: string | number) => <Money value={value} decimals={2} layout="inline" />
  const sansSigne = (value: string) => (value.startsWith('-') ? value.slice(1) : value)
  const phrases: ReactNode[] = []

  if (num(v.total) === 0 && num(v.retours.montant) === 0) {
    phrases.push(<>Aucune vente à la caisse {jour}.</>)
  } else {
    if (num(v.total) !== 0) {
      phrases.push(
        <>Ventes à la caisse {jour} : {montant(v.total)} pour {plural(v.transactions, 'ticket')}.</>,
      )
    }
    phrases.push(
      <>Bénéfice brut de {montant(r.benefice_brut)}, soit une marge brute de {r.marge_brute} %.</>,
    )
  }
  if (num(v.total) !== 0 || num(r.cout_marchandises_vendues) !== 0) {
    phrases.push(
      <>
        Détail des ventes : {montant(r.chiffre_affaires)} au prix de vente = coût des marchandises vendues{' '}
        {montant(r.cout_marchandises_vendues)} + bénéfice brut {montant(r.benefice_brut)}.
      </>,
    )
  }
  phrases.push(
    <>
      Stock au prix de vente : {montant(s.valeur_vente_ouverture)} au début {debutStock} (coût{' '}
      {montant(s.valeur_ouverture)} + marge potentielle {montant(s.marge_potentielle_ouverture)}), et{' '}
      {montant(s.valeur_vente_cloture)} restant en fin {finStock} (coût {montant(s.valeur_cloture)} + marge
      potentielle {montant(s.marge_potentielle_cloture)}).
    </>,
  )
  if ((s.negatifs_nombre ?? 0) > 0) {
    phrases.push(
      <>
        <strong>Alerte stock négatif :</strong> {plural(s.negatifs_nombre ?? 0, 'référence')} pour une valeur au coût de{' '}
        {montant(s.negatifs_valeur ?? '0')}. Régularisez par une entrée ou un inventaire.
      </>,
    )
  }
  if (num(d.total) !== 0) {
    phrases.push(
      num(r.benefice_net) >= 0 ? (
        <>Dépenses du jour : {montant(d.total)} ; bénéfice net de {montant(r.benefice_net)}.</>
      ) : (
        <>Dépenses du jour : {montant(d.total)} ; perte nette de {montant(sansSigne(r.benefice_net))}.</>
      ),
    )
  }
  if (v.retours.nombre > 0) {
    phrases.push(<>Retours du jour : {plural(v.retours.nombre, 'retour')} · {montant(v.retours.montant)}.</>)
  }
  if (num(v.credit_accorde) !== 0) {
    phrases.push(<>Crédit client accordé dans la journée : {montant(v.credit_accorde)}.</>)
  }
  return phrases
}

export default function DailyReport() {
  const { user, can } = useApp()
  const allowed = can('report.financial') && can('product.cost')
  const [debut, setDebut] = useState(isoAujourdhui)
  const [fin, setFin] = useState(isoAujourdhui)
  const [branche, setBranche] = useState('all')
  const plusieursBranches = (user?.branches.length ?? 0) > 1

  const periodeValide = Boolean(debut && fin && debut <= fin)
  const requete = useAsync(
    () =>
      reports.daily(
        debut === fin
          ? { date: debut, branche: branche === 'all' ? undefined : Number(branche) }
          : { debut, fin, branche: branche === 'all' ? undefined : Number(branche) },
      ),
    [debut, fin, branche],
    allowed && periodeValide,
  )
  const data = requete.data

  function changerDebut(value: string) {
    setDebut(value)
    if (value && value > fin) setFin(value)
  }

  function changerFin(value: string) {
    setFin(value)
    if (value && value < debut) setDebut(value)
  }

  function decalerPeriode(delta: number) {
    const decaleDebut = decalerJour(debut, delta)
    const decaleFin = decalerJour(fin, delta)
    setDebut(decaleDebut)
    setFin(decaleFin)
  }

  if (!allowed) {
    return (
      <Card title="Rapport journalier" subtitle="Accès restreint">
        <Empty
          title="Accès refusé"
          hint="Le rapport journalier demande les permissions « Voir le chiffre d'affaires global, les marges et les rapports financiers » et « Voir les prix d'achat, coûts et marges ». Demandez-les au propriétaire du magasin."
        />
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <Card
        title="Rapport journalier"
        subtitle={
          data
            ? `${data.perimetre.noms.join(' · ')} — ${
                data.periode.debut === data.periode.fin
                  ? jourLisible(data.periode.debut)
                  : `${jourLisible(data.periode.debut)} → ${jourLisible(data.periode.fin)}`
              }`
            : 'Le tableau du gérant pour une journée ou une période : stock, ventes de la caisse, reste et bénéfice'
        }
        action={
          data ? (
            <Badge tone={data.resultat.situation === 'benefice' ? 'green' : data.resultat.situation === 'perte' ? 'red' : 'slate'}>
              {data.resultat.situation === 'benefice' ? 'Bénéfice' : data.resultat.situation === 'perte' ? 'Perte' : 'Équilibre'}
            </Badge>
          ) : undefined
        }
      >
        <div className="flex flex-wrap items-end gap-3 px-5 py-4">
          <label className="w-40">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Du</span>
            <Input type="date" value={debut} onChange={(e) => changerDebut(e.target.value)} />
          </label>
          <label className="w-40">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Au</span>
            <Input type="date" value={fin} onChange={(e) => changerFin(e.target.value)} />
          </label>
          <Button size="sm" variant="outline" onClick={() => decalerPeriode(-1)}>
            Jour précédent
          </Button>
          <Button size="sm" variant="outline" onClick={() => decalerPeriode(1)}>
            Jour suivant
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const aujourdhui = isoAujourdhui()
              setDebut(aujourdhui)
              setFin(aujourdhui)
            }}
          >
            Aujourd’hui
          </Button>
          {plusieursBranches && (
            <label className="w-52">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Point de vente</span>
              <Select value={branche} onChange={(e) => setBranche(e.target.value)}>
                <option value="all">Toutes mes branches</option>
                {user!.branches.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <p className="max-w-md pb-2 text-xs leading-relaxed text-slate-500">
            Choisissez une journée ou une plage « Du … Au … » (ex. du 10 au 20 décembre), dans le fuseau
            du magasin. Les tickets annulés sont exclus ; le coût des marchandises suit le carnet de
            stock (ouverture + entrées − clôture).
          </p>
        </div>
      </Card>

      {!periodeValide ? (
        <Card title="Rapport journalier">
          <Empty
            title="Dates à corriger"
            hint="La date de début doit être antérieure ou égale à la date de fin, au format AAAA-MM-JJ."
          />
        </Card>
      ) : requete.error && !data ? (
        <Card>
          <ErrorState message={requete.error} onRetry={requete.refetch} />
        </Card>
      ) : !data ? (
        <Card title="Rapport journalier">
          <Skeleton rows={7} />
        </Card>
      ) : (
        <Sections data={data} canFix={can('stock.adjust')} onFixed={requete.refetch} />
      )}
    </div>
  )
}

function Sections({ data, canFix, onFixed }: { data: Report; canFix: boolean; onFixed: () => void }) {
  const v = data.ventes
  const r = data.resultat
  const s = data.stock
  const d = data.depenses
  const [fixTarget, setFixTarget] = useState<ReportStockNegative | null>(null)
  const [fixedNotice, setFixedNotice] = useState('')
  const benefice = num(r.benefice_net) >= 0
  const margeBrute = r.marge_brute
  const margeNette = r.marge_nette
  const caissiers = v.par_caissier.slice(0, 12)
  const produits = v.par_produit.slice(0, 15)

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        <Stat
          label="Ventes de la caisse"
          value={<Money value={v.total} />}
          tone="blue"
          icon={<Icon path={icons.cash} className="h-5 w-5" />}
          caption={plural(v.transactions, 'ticket')}
        />
        <Stat
          label="Stock au début (prix de vente)"
          value={<Money value={s.valeur_vente_ouverture} decimals={2} />}
          tone="violet"
          icon={<Icon path={icons.stock} className="h-5 w-5" />}
          caption={
            <>
              Coût <Money value={s.valeur_ouverture} layout="inline" /> + marge{' '}
              <Money value={s.marge_potentielle_ouverture} layout="inline" />
            </>
          }
        />
        <Stat
          label="Entrées de la période"
          value={<Money value={s.entrees} decimals={2} />}
          tone="amber"
          icon={<Icon path={icons.download} className="h-5 w-5" />}
          caption={`${plural(v.retours.nombre, 'retour')} · ${plural(d.nombre, 'dépense')}`}
        />
        <Stat
          label="Stock à la fin (prix de vente)"
          value={<Money value={s.valeur_vente_cloture} decimals={2} />}
          tone="green"
          icon={<Icon path={icons.box} className="h-5 w-5" />}
          caption={
            <>
              Coût <Money value={s.valeur_cloture} layout="inline" /> + marge{' '}
              <Money value={s.marge_potentielle_cloture} layout="inline" />
            </>
          }
        />
        <Stat
          label={benefice ? 'Bénéfice net' : 'Perte nette'}
          value={<Money value={r.benefice_net} />}
          tone={benefice ? 'green' : 'rose'}
          icon={<Icon path={benefice ? icons.check : icons.alert} className="h-5 w-5" />}
          caption={`Marge nette ${margeNette} %`}
        />
        <Stat
          label="Dépenses de la période"
          value={<Money value={d.total} />}
          tone="rose"
          icon={<Icon path={icons.minus} className="h-5 w-5" />}
          caption={plural(d.nombre, 'ligne')}
        />
      </div>

      <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-[11px] leading-relaxed text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
        <strong>Calcul du bénéfice :</strong> il utilise le <strong>coût d’achat</strong> du stock, pas sa valeur au prix de
        vente. Formule : Chiffre d’affaires − (Stock au début au coût d’achat + achats − stock à la fin au coût d’achat).
        Les montants « prix de vente » (coût d’achat + marge potentielle) sont indicatifs.
      </p>

      {(s.negatifs_nombre ?? 0) > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200"
        >
          <p className="text-sm font-black">
            ⚠ Stock négatif détecté : {plural(s.negatifs_nombre ?? 0, 'référence')} — valeur au coût{' '}
            <Money value={s.negatifs_valeur ?? '0'} decimals={2} layout="inline" />
          </p>
          <p className="mt-1 leading-relaxed">
            Un stock négatif est une dette de marchandise : il est bien compté en moins dans le stock final et le
            bénéfice. Régularisez-le par une entrée ou un inventaire.
          </p>
          {(s.negatifs ?? []).length > 0 && (
            <ul className="mt-2 space-y-1">
              {(s.negatifs ?? []).slice(0, 10).map((n) => (
                <li key={`${n.variant}-${n.branche_id}`} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong>{n.sku}</strong> · {n.nom}
                    {n.variante ? ` · ${n.variante}` : ''}
                    {n.branche ? ` (${n.branche})` : ''} : {qtyOf(n.quantite)} en stock · coût{' '}
                    <Money value={n.valeur_cout} decimals={2} layout="inline" />
                  </span>
                  {canFix ? (
                    <Button size="sm" variant="success" onClick={() => setFixTarget(n)}>
                      Corriger
                    </Button>
                  ) : (
                    <span className="text-[10px] opacity-80">Correction réservée au propriétaire</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {fixedNotice && (
        <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
          {fixedNotice}
        </p>
      )}

      {fixTarget && (
        <FixNegativeStockModal
          item={fixTarget}
          onClose={() => setFixTarget(null)}
          onDone={() => {
            setFixedNotice(`Stock de ${fixTarget.sku} corrigé (${fixTarget.branche}).`)
            setFixTarget(null)
            onFixed()
          }}
        />
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <Card
          title="Compte de résultat de la période"
          subtitle={
            data.periode.debut === data.periode.fin
              ? jourLisible(data.periode.debut)
              : `${jourLisible(data.periode.debut)} → ${jourLisible(data.periode.fin)}`
          }
        >
          <div className="space-y-1 px-5 py-4">
            <Ligne
              label={v.retours.nombre > 0 ? 'Chiffre d’affaires net' : 'Chiffre d’affaires'}
              value={<Money value={r.chiffre_affaires} />}
            />
            {v.retours.nombre > 0 && (
              <Ligne
                label="− Retours et avoirs déduits"
                value={<Money value={v.retours.montant} />}
                tone="text-slate-500 dark:text-slate-400"
              />
            )}
            <Ligne label="+ Stock au début de la période (coût d’achat)" value={<Money value={r.stock_initial} decimals={2} />} />
            <Ligne label="+ Achats de la période" value={<Money value={r.achats} />} />
            <Ligne label="+ Autres entrées de marchandise" value={<Money value={r.autres_entrees} />} />
            <Ligne label="Total des entrées" value={<Money value={r.entrees_de_marchandise} />} />
            <Ligne label="− Stock de la fin de période (coût d’achat)" value={<Money value={r.stock_final} decimals={2} />} />
            <Ligne label="= Coût des marchandises vendues" value={<Money value={r.cout_marchandises_vendues} />} strong />
            <Ligne label="Bénéfice brut" value={<Money value={r.benefice_brut} />} strong />
            <Ligne label="Marge brute" value={`${margeBrute} %`} />
            <Ligne label="Taux de marque" value={`${r.taux_de_marque} %`} />
            <Ligne label="− Dépenses d’exploitation" value={<Money value={r.depenses_exploitation} />} />
            <Ligne
              label="= Bénéfice net"
              value={<Money value={r.benefice_net} />}
              strong
              tone={benefice ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}
            />
            <Ligne label="Marge nette" value={`${margeNette} %`} />
          </div>
        </Card>

        <Card title="Ce que dit la période" subtitle="Analyse automatique, à recopier dans le carnet">
          <div className="px-5 py-4">
            <ul className="space-y-2">
              {phrasesJour(data).map((phrase, i) => (
                <li key={i} className="flex gap-2 text-sm text-slate-700 dark:text-slate-200">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
                  <span className="leading-relaxed">{phrase}</span>
                </li>
              ))}
            </ul>
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Petit label="Encaissé" value={<Money value={v.encaisse} />} />
              <Petit label="Crédit accordé" value={<Money value={v.credit_accorde} />} />
              <Petit label="Remises consenties" value={<Money value={v.remises} />} />
              <Petit label="TVA collectée" value={<Money value={v.taxe} />} />
              <Petit label="Coût direct des ventes" value={<Money value={v.cout_direct} />} />
              <Petit
                label="Retours"
                value={
                  <>
                    {v.retours.nombre} · <Money value={v.retours.montant} layout="inline" />
                  </>
                }
              />
            </div>
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Stock au prix de vente"
          subtitle="Prix de vente = coût d’achat + marge — la lecture claire du stock"
        >
          <div className="space-y-4 px-5 py-4">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-violet-200 bg-violet-50/60 p-3 dark:border-violet-500/30 dark:bg-violet-500/10">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300">
                  Début de journée
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-slate-900 dark:text-white">
                  <Money value={s.valeur_vente_ouverture} decimals={2} />
                </p>
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                  Coût <Money value={s.valeur_ouverture} layout="inline" /> + marge potentielle{' '}
                  <Money value={s.marge_potentielle_ouverture} layout="inline" />
                </p>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-500/30 dark:bg-emerald-500/10">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                  Fin de journée
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-slate-900 dark:text-white">
                  <Money value={s.valeur_vente_cloture} decimals={2} />
                </p>
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                  Coût <Money value={s.valeur_cloture} layout="inline" /> + marge potentielle{' '}
                  <Money value={s.marge_potentielle_cloture} layout="inline" />
                </p>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <Petit label="Achats du jour (coût)" value={<Money value={s.achats} decimals={2} />} />
              <Petit label="Autres entrées (coût)" value={<Money value={s.autres_entrees} decimals={2} />} />
              <Petit label="Entrées de marchandise" value={<Money value={s.entrees} decimals={2} />} />
              <Petit label="Unités au début" value={qtyOf(s.unites_ouverture)} />
              <Petit label="Unités à la fin" value={qtyOf(s.unites_cloture)} />
              <Petit
                label="Références"
                value={`${s.references_cloture} (début : ${s.references_ouverture})`}
              />
            </div>
            <p className="rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600 dark:bg-white/5 dark:text-slate-300">
              Exemple : 5 unités achetées 2 000 FC et vendues 3 000 FC = stock de départ 15 000 FC
              (coût 10 000 FC + marge potentielle 5 000 FC). Après la vente d’une unité à 3 000 FC, il
              reste 12 000 FC au prix de vente (coût 8 000 FC + marge potentielle 4 000 FC) et la
              journée réalise 3 000 FC de ventes dont 2 000 FC de coût et 1 000 FC de bénéfice.
            </p>
          </div>
        </Card>

        <Card
          title="Caissiers"
          subtitle="Ce que chacun a encaissé dans la journée"
        >
          <Table
            columns={COLONNES_CAISSIER}
            rows={caissiers}
            rowKey={(c) => c.nom}
            empty={<Empty title="Aucun caissier" hint="Aucune vente de caisse n’est enregistrée ce jour-là." />}
          />
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card
          title="Produits vendus"
          subtitle={`${plural(v.par_produit.length, 'référence classée', 'références classées')} · ${plural(v.transactions, 'ticket')}`}
        >
          <Table
            columns={COLONNES_PRODUIT}
            rows={produits}
            rowKey={(p) => p.sku}
            empty={<Empty title="Aucun produit vendu" hint="Le tableau se remplit avec la première référence vendue." />}
          />
        </Card>

        <Card
          title="Tickets de la période"
          subtitle="Dans l’ordre de la période, tickets annulés exclus"
        >
          <Table
            columns={COLONNES_TICKET}
            rows={v.tickets}
            rowKey={(t) => t.numero}
            empty={<Empty title="Aucun ticket" hint="La caisse n’a rien encaissé ce jour-là." />}
          />
        </Card>
      </div>
    </>
  )
}

function Ligne({
  label,
  value,
  strong,
  tone,
}: {
  label: string
  value: ReactNode
  strong?: boolean
  tone?: string
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-dashed border-slate-100 py-1.5 last:border-0 dark:border-white/5">
      <span className={cx('text-xs', strong ? 'font-bold text-slate-800 dark:text-slate-100' : 'text-slate-500')}>{label}</span>
      <span
        className={cx(
          'text-sm tabular-nums',
          strong ? 'font-extrabold text-slate-900 dark:text-white' : 'font-semibold text-slate-700 dark:text-slate-200',
          tone,
        )}
      >
        {value}
      </span>
    </div>
  )
}

function Petit({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 dark:bg-white/5">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      <span className="text-right text-xs font-bold text-slate-700 tabular-nums dark:text-slate-200">{value}</span>
    </div>
  )
}

const COLONNES_CAISSIER: Column<Report['ventes']['par_caissier'][number]>[] = [
  { key: 'nom', label: 'Caissier', cell: (c) => <span className="font-semibold text-slate-800 dark:text-slate-100">{c.nom}</span> },
  { key: 'tickets', label: 'Tickets', align: 'right', cell: (c) => `${c.tickets}` },
  { key: 'total', label: 'Ventes', align: 'right', cell: (c) => <Money value={c.total} layout="inline" /> },
  { key: 'cout', label: 'Coût', align: 'right', cell: (c) => <Money value={c.cout} layout="inline" /> },
  { key: 'benefice', label: 'Bénéfice', align: 'right', cell: (c) => <span className="font-semibold"><Money value={c.benefice} layout="inline" /></span> },
  { key: 'marge', label: 'Marge', align: 'right', cell: (c) => <Badge tone={num(c.marge) >= 0 ? 'green' : 'red'}>{c.marge} %</Badge> },
]

const COLONNES_PRODUIT: Column<Report['ventes']['par_produit'][number]>[] = [
  {
    key: 'nom',
    label: 'Référence',
    cell: (p) => (
      <span>
        <span className="block font-semibold text-slate-800 dark:text-slate-100">{p.nom}</span>
        <span className="font-mono text-[11px] text-slate-500">{p.sku}</span>
      </span>
    ),
  },
  { key: 'unites', label: 'Unités', align: 'right', cell: (p) => qtyOf(p.unites) },
  { key: 'total', label: 'Vendu', align: 'right', cell: (p) => <Money value={p.total} layout="inline" /> },
  { key: 'cout', label: 'Coût', align: 'right', cell: (p) => <Money value={p.cout} layout="inline" /> },
  { key: 'benefice', label: 'Bénéfice', align: 'right', cell: (p) => <span className="font-semibold"><Money value={p.benefice} layout="inline" /></span> },
  { key: 'marge', label: 'Marge', align: 'right', cell: (p) => <Badge tone={num(p.marge) >= 0 ? 'green' : 'red'}>{p.marge} %</Badge> },
]

const COLONNES_TICKET: Column<Report['ventes']['tickets'][number]>[] = [
  { key: 'heure', label: 'Heure', cell: (t) => <span className="tabular-nums">{t.heure}</span> },
  { key: 'numero', label: 'Ticket', cell: (t) => <span className="font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-100">{t.numero}</span> },
  { key: 'caissier', label: 'Caissier', cell: (t) => <span className="text-xs text-slate-500">{t.caissier}</span> },
  { key: 'total', label: 'Total', align: 'right', cell: (t) => <Money value={t.total} layout="inline" /> },
  { key: 'cout', label: 'Coût', align: 'right', cell: (t) => <Money value={t.cout} layout="inline" /> },
  { key: 'benefice', label: 'Bénéfice', align: 'right', cell: (t) => <span className="font-semibold"><Money value={t.benefice} layout="inline" /></span> },
]
