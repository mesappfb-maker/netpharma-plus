import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'
import { Badge, Button, Card, Empty, ErrorState, Icon, Input, Select, Skeleton, Stat, Table, cx, icons } from '../components/ui'
import type { Column } from '../components/ui'
import { BarChart, Donut, ProgressRow } from '../components/Charts'
import { InvoicePrintOverlay } from '../components/Invoice'
import { Money } from '../components/Money'
import { useApp } from '../components/AppShell'
import { ApiError } from '../api/client'
import { reports } from '../api/resources'
import { useAsync } from '../api/useAsync'
import type { MonthlyReport as Report, ReportEvolution, ReportStockAlert, ReportStockNegative } from '../api/types'
import { FixNegativeStockModal } from '../components/FixNegativeStockModal'
import { num, plural, qtyOf } from '../lib/format'
import { useDisplayCurrency } from '../lib/displayCurrency'

const PIE = ['#4f7cff', '#8b5cf6', '#10b981', '#f59e0b', '#06b6d4', '#ef4444']

const MODES: Record<string, string> = {
  cash: 'Espèces',
  card: 'Carte',
  mobile_money: 'Mobile Money',
  bank: 'Virement / chèque',
  credit: 'Crédit client',
}

/** « 2026-10 » → « Octobre 2026 », le mois tel qu'il est écrit sur le carnet du gérant. */
function libelleDuMois(clef: string) {
  const jour = new Date(`${clef}-01T12:00:00`)
  if (Number.isNaN(jour.getTime())) return clef
  return new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric' })
    .format(jour)
    .replace(/^./, (c) => c.toUpperCase())
}

const dateFrancaise = (iso: string) => {
  const jour = new Date(`${iso}T12:00:00`)
  // Une date vide ne doit pas faire tomber l'écran : Intl.format lance une RangeError sur Invalid Date.
  if (Number.isNaN(jour.getTime())) return '—'
  return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' }).format(jour)
}

const MOIS_FRANCAIS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
]

/** « 2026-12-26 » → « 26 décembre 2026 » (sans zéro de tête), comme la phrase du moteur. */
function jourLisible(iso: string) {
  const jour = new Date(`${iso}T12:00:00`)
  if (Number.isNaN(jour.getTime())) return iso
  return `${jour.getDate()} ${MOIS_FRANCAIS[jour.getMonth()]} ${jour.getFullYear()}`
}

/** Les douze derniers mois, du plus récent au plus ancien : le rapport est mensuel. */
function clefsDesMois(count = 12) {
  const maintenant = new Date()
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(maintenant.getFullYear(), maintenant.getMonth() - i, 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  })
}

/** Du 1er au dernier jour du mois, ou jusqu'à aujourd'hui si c'est le mois en cours. */
function periodeDuMois(clef: string) {
  const [annee, mois] = clef.split('-').map(Number)
  const dernier = new Date(annee, mois, 0).getDate()
  const aujourdhui = new Date()
  const enCours = aujourdhui.getFullYear() === annee && aujourdhui.getMonth() + 1 === mois
  const jour = enCours ? Math.min(aujourdhui.getDate(), dernier) : dernier
  return { debut: `${clef}-01`, fin: `${clef}-${String(jour).padStart(2, '0')}` }
}

const part = (valeur: string, total: number) => (total > 0 ? Math.round((num(valeur) / total) * 100) : 0)

/**
 * Le moteur renvoie l'analyse déjà rédigée en texte brut (montants en FC).
 * On la réécrit ici à partir des chiffres de la période, avec les montants composés
 * au format Excel et dans la devise d'affichage choisie.
 */
function phrasesAnalyse(data: Report): ReactNode[] {
  const v = data.ventes
  const r = data.resultat
  const inv = data.inventaire
  const cmp = data.comparaison
  const montant = (value: string | number) => <Money value={value} decimals={2} layout="inline" />
  const sansSigne = (value: string) => (value.startsWith('-') ? value.slice(1) : value)
  const phrases: ReactNode[] = [
    <>Chiffre d’affaires de {montant(v.total)} sur {v.jours_actifs || 1} jour(s) d’activité.</>,
    <>Coût des marchandises vendues : {montant(r.cout_marchandises_vendues)}.</>,
    <>Bénéfice brut de {montant(r.benefice_brut)}, soit une marge brute de {r.marge_brute} %.</>,
  ]
  if (num(r.benefice_net) >= 0) {
    phrases.push(
      <>Dépenses d’exploitation de {montant(r.depenses_exploitation)} : le commerce a réalisé un bénéfice net de {montant(r.benefice_net)}.</>,
    )
  } else {
    phrases.push(
      <>Dépenses d’exploitation de {montant(r.depenses_exploitation)} : le commerce a travaillé à perte de {montant(sansSigne(r.benefice_net))}.</>,
    )
  }
  for (const [ligne, debut] of [
    [cmp.ventes, 'Les ventes ont'],
    [cmp.achats, 'Les achats ont'],
    [cmp.depenses, 'Les dépenses ont'],
  ] as const) {
    if (ligne.evolution) {
      phrases.push(
        <>
          {debut} {num(ligne.evolution) > 0 ? 'augmenté' : 'baissé'} de {sansSigne(ligne.evolution)} % par rapport à la période
          précédente.
        </>,
      )
    }
  }
  if (cmp.stock_final.evolution) {
    phrases.push(
      <>
        La valeur du stock a {num(cmp.stock_final.evolution) > 0 ? 'augmenté' : 'diminué'} de {sansSigne(cmp.stock_final.evolution)} %
        par rapport à la période précédente.
      </>,
    )
  }
  if ((inv.negatifs_nombre ?? 0) > 0) {
    phrases.push(
      <>
        <strong>Alerte stock négatif :</strong> {plural(inv.negatifs_nombre ?? 0, 'référence')} pour une valeur au coût de{' '}
        {montant(inv.negatifs_valeur ?? '0')}. Régularisez par une entrée ou un inventaire.
      </>,
    )
  }
  const ruptures = inv.stocks_actuels.rupture.length
  if (ruptures > 0) phrases.push(<>{ruptures} référence(s) sont en rupture de stock.</>)
  const dormants = inv.stocks_actuels.dormants.length
  if (dormants > 0) phrases.push(<>{dormants} référence(s) dorment : aucune vente depuis 45 jours.</>)
  if (num(inv.ecarts_inventaire) !== 0) {
    phrases.push(<>Les écarts d’inventaire portent sur {montant(inv.ecarts_inventaire)} : à contrôler (casse, vol, saisie).</>)
  }
  if (num(inv.pertes_constatees) !== 0) {
    phrases.push(<>Pertes constatées sur la période : {montant(inv.pertes_constatees)}.</>)
  }
  if (num(v.credit_accorde) !== 0) {
    phrases.push(<>Crédit client accordé sur la période : {montant(v.credit_accorde)}.</>)
  }
  if (v.jour_record) {
    phrases.push(<>La meilleure journée reste le {jourLisible(v.jour_record.date)} avec {montant(v.jour_record.total)}.</>)
  }
  return phrases
}

export default function MonthlyReport() {
  const { user, can } = useApp()
  // Le rapport porte chiffre d'affaires, coûts et marges : même exigence que le backend
  // (`report.financial` ET `product.cost`), pour qu'un profil financier sans coût ne le lise pas.
  const allowed = can('report.financial') && can('product.cost')
  const [moisDisponibles] = useState(clefsDesMois)
  const [mois, setMois] = useState(() => clefsDesMois()[0])
  const [mode, setMode] = useState<'mois' | 'periode'>('mois')
  const [debut, setDebut] = useState(() => periodeDuMois(clefsDesMois()[0]).debut)
  const [fin, setFin] = useState(() => periodeDuMois(clefsDesMois()[0]).fin)
  const [branche, setBranche] = useState('all')
  const [printing, setPrinting] = useState(false)
  const [dossier, setDossier] = useState('')
  const [panne, setPanne] = useState('')
  const [exporte, setExporte] = useState(false)

  const periodeValide = mode === 'mois' || (Boolean(debut) && Boolean(fin) && debut <= fin)
  const filtre = () =>
    mode === 'periode'
      ? { debut, fin, branche: branche === 'all' ? undefined : Number(branche) }
      : { mois, branche: branche === 'all' ? undefined : Number(branche) }

  const requete = useAsync(
    () => reports.monthly(filtre()),
    [mode, mois, debut, fin, branche],
    allowed && periodeValide,
  )
  const data = periodeValide ? requete.data : null

  useEffect(() => {
    setDossier('')
    setPanne('')
  }, [mode, mois, debut, fin, branche])

  function choisirMode(suivant: string) {
    if (suivant === 'periode') {
      const defaut = periodeDuMois(mois)
      setDebut(defaut.debut)
      setFin(defaut.fin)
    }
    setMode(suivant === 'periode' ? 'periode' : 'mois')
  }

  if (!allowed) {
    return (
      <Card title="Rapport mensuel" subtitle="Accès restreint">
        <Empty
          title="Accès refusé"
          hint="Le rapport mensuel demande les permissions « Voir le chiffre d'affaires global, les marges et les rapports financiers » et « Voir les prix d'achat, coûts et marges ». Demandez-les au propriétaire du magasin."
        />
      </Card>
    )
  }

  const plusieursBranches = (user?.branches.length ?? 0) > 1

  /** Le serveur nomme la pièce (rapport-2026-09.pdf) : deux postes sur la même période écrivent la même chose. */
  async function telecharger(format: 'pdf' | 'xlsx') {
    if (!periodeValide) return
    setExporte(true)
    setPanne('')
    try {
      setDossier(await reports.monthlyFile(format, filtre()))
    } catch (error) {
      setDossier('')
      setPanne(error instanceof ApiError ? error.message : "Le document n'a pas pu être préparé sur ce poste.")
    } finally {
      setExporte(false)
    }
  }

  return (
    <div className="space-y-4">
      <Card
        title="Rapport mensuel"
        subtitle={
          data
            ? `${data.perimetre.noms.join(' · ')} — du ${dateFrancaise(data.periode.debut)} au ${dateFrancaise(data.periode.fin)}`
            : 'Le compte de résultat de la période, tel que l’établit le gérant'
        }
        action={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!data || exporte || requete.loading || !periodeValide}
              icon={<Icon path={icons.download} className="h-4 w-4" />}
              onClick={() => void telecharger('pdf')}
            >
              PDF
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!data || exporte || requete.loading || !periodeValide}
              icon={<Icon path={icons.download} className="h-4 w-4" />}
              onClick={() => void telecharger('xlsx')}
            >
              Excel
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!data || requete.loading}
              icon={<Icon path={icons.print} className="h-4 w-4" />}
              onClick={() => setPrinting(true)}
            >
              Imprimer
            </Button>
          </div>
        }
      >
        <div className="flex flex-wrap items-end gap-3 px-5 py-4">
          <label className="w-44">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Période</span>
            <Select value={mode} onChange={(e) => choisirMode(e.target.value)}>
              <option value="mois">Mois entier</option>
              <option value="periode">Dates personnalisées</option>
            </Select>
          </label>
          {mode === 'mois' ? (
            <label className="w-48">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Mois</span>
              <Select value={mois} onChange={(e) => setMois(e.target.value)}>
                {moisDisponibles.map((clef) => (
                  <option key={clef} value={clef}>
                    {libelleDuMois(clef)}
                  </option>
                ))}
              </Select>
            </label>
          ) : (
            <>
              <label className="w-40">
                <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Du</span>
                <Input type="date" value={debut} onChange={(e) => setDebut(e.target.value)} />
              </label>
              <label className="w-40">
                <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Au</span>
                <Input type="date" value={fin} onChange={(e) => setFin(e.target.value)} />
              </label>
            </>
          )}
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
          {mode === 'periode' && !periodeValide ? (
            <p className="pb-2 text-xs font-medium text-rose-700 dark:text-rose-400">
              {debut && fin ? 'Le dernier jour doit venir après le premier.' : 'Choisissez les deux dates.'}
            </p>
          ) : (
            <p className="max-w-md pb-2 text-xs leading-relaxed text-slate-500">
              Le coût des marchandises se lit sur le carnet : stock du début, achats de la période, stock de fin. Les
              tickets annulés n’entrent dans aucune ligne.
            </p>
          )}
        </div>
        {dossier && (
          <p className="border-t border-slate-100 px-5 py-2.5 text-xs text-emerald-700 dark:border-slate-800 dark:text-emerald-400">
            Document préparé : <b>{dossier}</b> — rangez-le dans vos archives ou envoyez-le à votre comptable.
          </p>
        )}
        {panne && (
          <p className="border-t border-slate-100 px-5 py-2.5 text-xs text-rose-700 dark:border-slate-800 dark:text-rose-400">
            {panne}
          </p>
        )}
      </Card>

      {!periodeValide ? (
        <Card title="Rapport mensuel">
          <Empty
            title="Période incomplète"
            hint="Choisissez une date de début et une date de fin, la fin après le début."
          />
        </Card>
      ) : requete.error && !data ? (
        <Card>
          <ErrorState message={requete.error} onRetry={requete.refetch} />
        </Card>
      ) : !data ? (
        <Card title={mode === 'periode' ? 'Rapport de la période' : libelleDuMois(mois)}>
          <Skeleton rows={7} />
        </Card>
      ) : (
        <Sections data={data} canFix={can('stock.adjust')} onFixed={requete.refetch} />
      )}

      {printing && data && (
        <InvoicePrintOverlay
          intro={
            mode === 'periode'
              ? `Rapport — du ${dateFrancaise(data.periode.debut)} au ${dateFrancaise(data.periode.fin)}`
              : `Rapport mensuel — ${libelleDuMois(mois)}`
          }
          onClose={() => setPrinting(false)}
        >
          <DocumentImprimable data={data} />
        </InvoicePrintOverlay>
      )}
    </div>
  )
}

function Sections({ data, canFix, onFixed }: { data: Report; canFix: boolean; onFixed: () => void }) {
  const { mainText } = useDisplayCurrency()
  const v = data.ventes
  const r = data.resultat
  const inv = data.inventaire
  const dep = data.depenses
  const [fixTarget, setFixTarget] = useState<ReportStockNegative | null>(null)
  const [fixedNotice, setFixedNotice] = useState('')
  const reglements = v.par_reglement.reduce((s, p) => s + num(p.total), 0)
  const rayons = v.par_rayon.slice(0, 8)
  const rayonMax = Math.max(...rayons.map((x) => num(x.total)), 1)
  const caissiers = v.par_caissier.slice(0, 8)
  const caissierMax = Math.max(...caissiers.map((x) => num(x.total)), 1)
  const familles = dep.par_famille.slice(0, 8)
  const familleMax = Math.max(...familles.map((x) => num(x.total)), 1)
  const fournisseurs = data.achats.par_fournisseur.slice(0, 8)
  const fournisseurMax = Math.max(...fournisseurs.map((x) => num(x.total)), 1)
  const serie = v.par_jour.map((j) => ({ label: j.date.slice(8), value: num(j.total) }))
  const benefice = num(r.benefice_net) >= 0

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        <Stat label="Chiffre d’affaires" value={<Money value={v.total} />} tone="blue" icon={<Icon path={icons.cash} className="h-5 w-5" />} />
        <Stat
          label={benefice ? 'Bénéfice net' : 'Perte nette'}
          value={<Money value={r.benefice_net} />}
          tone={benefice ? 'green' : 'rose'}
          icon={<Icon path={benefice ? icons.check : icons.alert} className="h-5 w-5" />}
        />
        <Stat label="Marge brute" value={`${r.marge_brute} %`} tone="violet" icon={<Icon path={icons.report} className="h-5 w-5" />} />
        <Stat
          label="Coût des marchandises"
          value={<Money value={r.cout_marchandises_vendues} />}
          tone="amber"
          icon={<Icon path={icons.truck} className="h-5 w-5" />}
        />
        <Stat label="Tickets encaissés" value={`${v.transactions}`} tone="blue" icon={<Icon path={icons.pos} className="h-5 w-5" />} />
        <Stat label="Stock à la fin" value={<Money value={inv.stock_final} decimals={2} />} tone="green" icon={<Icon path={icons.stock} className="h-5 w-5" />} />
      </div>

      {(inv.negatifs_nombre ?? 0) > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200"
        >
          <p className="text-sm font-black">
            ⚠ Stock négatif détecté : {plural(inv.negatifs_nombre ?? 0, 'référence')} — valeur au coût{' '}
            <Money value={inv.negatifs_valeur ?? '0'} decimals={2} layout="inline" />
          </p>
          <p className="mt-1 leading-relaxed">
            Un stock négatif est une dette de marchandise : il est bien compté en moins dans le stock final et le
            bénéfice. Régularisez-le par une entrée ou un inventaire.
          </p>
          {(inv.negatifs ?? []).length > 0 && (
            <ul className="mt-2 space-y-1">
              {(inv.negatifs ?? []).slice(0, 10).map((n) => (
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
        <Card title="Compte de résultat" subtitle={`${libelleDuMois(data.periode.debut.slice(0, 7))} · ${plural(data.periode.jours, 'jour')}`}>
          <div className="space-y-1 px-5 py-4">
            <Ligne label="Chiffre d’affaires" value={<Money value={r.chiffre_affaires} />} />
            <Ligne label="+ Stock du début" value={<Money value={r.stock_initial} />} />
            <Ligne label="+ Achats du mois" value={<Money value={r.achats} />} />
            <Ligne label="+ Autres entrées de marchandise" value={<Money value={r.autres_entrees} />} />
            <Ligne label="Total des entrées" value={<Money value={r.entrees_de_marchandise} />} />
            <Ligne label="− Stock de la fin" value={<Money value={r.stock_final} decimals={2} />} />
            <Ligne label="= Coût des marchandises vendues" value={<Money value={r.cout_marchandises_vendues} />} strong />
            <Ligne label="Bénéfice brut" value={<Money value={r.benefice_brut} />} strong />
            <Ligne label="Marge brute" value={`${r.marge_brute} %`} />
            <Ligne label="Taux de marque" value={`${r.taux_de_marque} %`} />
            <Ligne label="− Dépenses d’exploitation" value={<Money value={r.depenses_exploitation} />} />
            <Ligne
              label="= Bénéfice net"
              value={<Money value={r.benefice_net} />}
              strong
              tone={benefice ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}
            />
            <Ligne label="Marge nette" value={`${r.marge_nette} %`} />
          </div>
        </Card>

        <Card title="Ce que dit le mois" subtitle="Analyse automatique, à recopier dans le carnet">
          <div className="px-5 py-4">
            <ul className="space-y-2">
              {phrasesAnalyse(data).map((phrase, i) => (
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
              <Petit label="Moyenne par jour d’activité" value={<Money value={v.moyenne_par_jour} />} />
              <Petit label="Retours" value={<>{v.retours.nombre} · <Money value={v.retours.montant} layout="inline" /></>} />
            </div>
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card
          title="Ventes jour par jour"
          subtitle={`${plural(v.jours_actifs, 'jour d’activité', 'jours d’activité')} sur ${data.periode.jours}`}
          className="xl:col-span-2"
        >
          <div className="px-4 pb-2 pt-4">
            {num(v.total) > 0 ? (
              <BarChart data={serie} height={190} formatter={(value) => mainText(value)} />
            ) : (
              <Empty title="Aucune vente ce mois-ci" hint="Le carreau reste vide tant que la caisse n’a rien encaissé." />
            )}
          </div>
          {v.jour_record && (
            <div className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500 dark:border-white/5">
              Meilleure journée : <span className="font-semibold text-slate-700 dark:text-slate-200">{dateFrancaise(v.jour_record.date)}</span>{' '}
              avec <span className="font-semibold text-slate-700 dark:text-slate-200"><Money value={v.jour_record.total} layout="inline" /></span>
            </div>
          )}
        </Card>

        <Card title="Comment les clients paient" subtitle="Répartition des encaissements">
          <div className="p-5">
            {reglements > 0 ? (
              <Donut
                data={v.par_reglement.map((p, i) => ({
                  label: MODES[p.mode] ?? p.mode,
                  value: part(p.total, reglements),
                  color: PIE[i % PIE.length],
                }))}
                center="Encaissements"
              />
            ) : (
              <Empty title="Aucun paiement" hint="Le graphique se remplit dès la première vente." />
            )}
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Rayons qui vendent" subtitle="Chiffre d’affaires par rayon du catalogue">
          <div className="px-5 py-3">
            {rayons.length ? (
              rayons.map((rayon) => (
                <ProgressRow
                  key={rayon.categorie}
                  label={rayon.categorie}
                  sub={<><Money value={rayon.total} layout="inline" /> · {plural(num(rayon.unites), 'unité')}</>}
                  value={num(rayon.total)}
                  max={rayonMax}
                />
              ))
            ) : (
              <Empty title="Aucun rayon concerné" hint="Rien n’a été vendu dans le catalogue ce mois-ci." />
            )}
          </div>
        </Card>

        <Card title="Caissiers" subtitle="Ce que chacun a encaissé dans le mois">
          <div className="px-5 py-3">
            {caissiers.length ? (
              caissiers.map((c) => (
                <ProgressRow
                  key={c.nom}
                  label={c.nom}
                  sub={<><Money value={c.total} layout="inline" /> · {plural(c.transactions, 'ticket')}</>}
                  value={num(c.total)}
                  max={caissierMax}
                  tone="emerald"
                />
              ))
            ) : (
              <Empty title="Aucun caissier" hint="Les ventes du mois ne portent encore aucun nom." />
            )}
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Produits les plus vendus"
          subtitle={
            v.produit_le_plus_vendu
              ? `${plural(v.par_produit.length, 'référence classée', 'références classées')} · le moins vendu : ${v.produit_le_moins_vendu?.nom ?? '—'}`
              : 'Aucune référence vendue'
          }
        >
          <Table
            columns={COLONNES_PRODUIT}
            rows={v.par_produit.slice(0, 12)}
            rowKey={(p) => p.sku}
            empty={<Empty title="Aucun produit vendu" hint="Le tableau se remplit avec la première référence vendue." />}
          />
        </Card>

        <Card title="Là où la marge est la plus forte" subtitle="Au moins 10 % de marge sur la période">
          <Table
            columns={COLONNES_MARGE}
            rows={data.produits.forte_marge}
            rowKey={(p) => p.sku}
            empty={<Empty title="Aucune marge à signaler" hint="Les prix d’achat sont trop proches des prix de vente." />}
          />
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Achats de la période"
          subtitle={`${plural(data.achats.receptions, 'réception')} · ${plural(data.achats.commandes, 'bon de commande', 'bons de commande')} · ${plural(data.achats.par_fournisseur.length, 'fournisseur')}`}
        >
          <div className="px-5 py-3">
            <Total label="Marchandise entrée en stock" value={<Money value={data.achats.marchandises} />} tone="text-amber-600 dark:text-amber-400" />
            {fournisseurs.length ? (
              fournisseurs.map((f) => (
                <ProgressRow
                  key={f.fournisseur}
                  label={f.fournisseur}
                  sub={<><Money value={f.total} layout="inline" /> · {plural(f.receptions, 'réception')}</>}
                  value={num(f.total)}
                  max={fournisseurMax}
                  tone="amber"
                />
              ))
            ) : (
              <Empty title="Aucune réception" hint="Aucune marchandise n’est entrée en stock sur cette période." />
            )}
          </div>
        </Card>

        <Card title="Dépenses" subtitle={`${plural(dep.nombre, 'ligne classée', 'lignes classées')} par nature`}>
          <div className="px-5 py-3">
            <Total label="Total du mois" value={<Money value={dep.total} />} tone="text-rose-600 dark:text-rose-400" />
            {familles.length ? (
              familles.map((f) => (
                <ProgressRow
                  key={f.code}
                  label={f.libelle}
                  sub={<><Money value={f.total} layout="inline" /> · {plural(f.nombre, 'ligne')}</>}
                  value={num(f.total)}
                  max={familleMax}
                  tone="rose"
                />
              ))
            ) : (
              <Empty title="Aucune dépense" hint="Rien n’est sorti de la caisse sur cette période." />
            )}
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card
          title="Mouvements de stock"
          subtitle={
            <>
              Entrées <Money value={inv.entrees} layout="inline" /> · sorties <Money value={inv.sorties} layout="inline" />
            </>
          }
        >
          <Table
            columns={COLONNES_MOUVEMENTS}
            rows={inv.par_nature}
            rowKey={(m) => m.code}
            empty={<Empty title="Aucun mouvement" hint="Le stock n’a pas bougé de la période." />}
          />
          <div className="grid gap-2 border-t border-slate-100 px-5 py-3 text-xs dark:border-white/5 sm:grid-cols-2">
            <Petit label="Références en stock" value={`${inv.references_finales} (début : ${inv.references_initiales})`} />
            <Petit label="Unités en stock" value={`${qtyOf(inv.unites_finale)} (début : ${qtyOf(inv.unites_initiales)})`} />
            <Petit label="Écarts d’inventaire" value={<Money value={inv.ecarts_inventaire} />} />
            <Petit label="Pertes constatées" value={<Money value={inv.pertes_constatees} />} />
          </div>
        </Card>

        <Card
          title="Comparaison avec la période précédente"
          subtitle={`du ${dateFrancaise(data.comparaison.periode_precedente.debut)} au ${dateFrancaise(data.comparaison.periode_precedente.fin)}`}
        >
          <div className="space-y-1 px-5 py-4">
            <Ligne label="Chiffre d’affaires" value={<Money value={data.comparaison.ventes.actuel} />} delta={data.comparaison.ventes} />
            <Ligne label="Tickets" value={`${data.comparaison.transactions.actuel}`} delta={data.comparaison.transactions} />
            <Ligne label="Achats" value={<Money value={data.comparaison.achats.actuel} />} delta={data.comparaison.achats} />
            <Ligne label="Dépenses" value={<Money value={data.comparaison.depenses.actuel} />} delta={data.comparaison.depenses} />
            <Ligne label="Bénéfice brut" value={<Money value={data.comparaison.benefice_brut.actuel} />} delta={data.comparaison.benefice_brut} />
            <Ligne label="Bénéfice net" value={<Money value={data.comparaison.benefice_net.actuel} />} delta={data.comparaison.benefice_net} strong />
            <Ligne label="Stock de fin" value={<Money value={data.comparaison.stock_final.actuel} />} delta={data.comparaison.stock_final} />
          </div>
        </Card>
      </div>

      <Alertes data={data} />
    </>
  )
}

const ONGLETS = [
  { clef: 'rupture', label: 'Ruptures', note: 'Ces références sont à zéro : le client repart sans.', tone: 'red' },
  { clef: 'dormants', label: 'Sans vente depuis 45 jours', note: 'Argent immobilisé : cet argent dort en rayon.', tone: 'amber' },
  { clef: 'faible_rotation', label: 'Trop de stock', note: 'Plus de 90 jours de couverture : la commande était trop grosse.', tone: 'blue' },
] as const

type Onglet = (typeof ONGLETS)[number]['clef']

function Alertes({ data }: { data: Report }) {
  const [onglet, setOnglet] = useState<Onglet>('rupture')
  const lignes = data.produits[onglet]
  const courant = ONGLETS.find((o) => o.clef === onglet)!
  return (
    <Card
      title="Marchandise à surveiller"
      subtitle="Ce qui manque, ce qui dort, ce qui risque de dormir encore"
      action={
        <span className="flex flex-wrap gap-1.5">
          {ONGLETS.map((o) => (
            <button
              key={o.clef}
              onClick={() => setOnglet(o.clef)}
              className={cx(
                'rounded-full px-3 py-1 text-[11px] font-semibold transition',
                onglet === o.clef
                  ? 'bg-brand-700 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/10 dark:text-slate-300 dark:hover:bg-white/15',
              )}
            >
              {o.label} · {data.produits[o.clef].length}
            </button>
          ))}
        </span>
      }
    >
      <Table
        columns={COLONNES_ALERTE}
        rows={lignes}
        rowKey={(a) => `${a.sku}-${a.branche}`}
        empty={<Empty title="Rien à signaler" hint="Aucune référence dans cette colonne." />}
      />
      <div className="border-t border-slate-100 px-5 py-2 text-[11px] text-slate-500 dark:border-white/5">{courant.note}</div>
    </Card>
  )
}

function Ligne({
  label,
  value,
  strong,
  tone,
  delta,
}: {
  label: string
  value: ReactNode
  strong?: boolean
  tone?: string
  delta?: ReportEvolution | { actuel: number; precedent: number; evolution: string | null }
}) {
  const evolution = delta?.evolution
  const hausse = num(evolution) >= 0
  return (
    <div className="flex items-center justify-between gap-3 border-b border-dashed border-slate-100 py-1.5 last:border-0 dark:border-white/5">
      <span className={cx('text-xs', strong ? 'font-bold text-slate-800 dark:text-slate-100' : 'text-slate-500')}>{label}</span>
      <span className="flex items-center gap-2">
        {delta && (
          <Badge tone={evolution === null ? 'slate' : hausse ? 'green' : 'red'}>
            {evolution === null ? '—' : `${hausse ? '+' : ''}${evolution} %`}
          </Badge>
        )}
        {delta && (
          <span className="hidden text-[11px] text-slate-400 sm:inline">
            avant : {typeof delta.precedent === 'number' ? delta.precedent : <Money value={delta.precedent} layout="inline" />}
          </span>
        )}
        <span
          className={cx(
            'text-sm tabular-nums',
            strong ? 'font-extrabold text-slate-900 dark:text-white' : 'font-semibold text-slate-700 dark:text-slate-200',
            tone,
          )}
        >
          {value}
        </span>
      </span>
    </div>
  )
}

function Petit({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 dark:bg-white/5">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      <span className="text-xs font-bold text-slate-700 tabular-nums dark:text-slate-200">{value}</span>
    </div>
  )
}

function Total({ label, value, tone }: { label: string; value: ReactNode; tone: string }) {
  return (
    <div className="mb-3 flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 dark:bg-white/5">
      <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      <span className={cx('text-lg font-extrabold tabular-nums', tone)}>{value}</span>
    </div>
  )
}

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
  { key: 'total', label: 'Vendu', align: 'right', cell: (p) => <span className="font-semibold"><Money value={p.total} /></span> },
]

const COLONNES_MARGE: Column<Report['produits']['forte_marge'][number]>[] = [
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
  { key: 'total', label: 'Vendu', align: 'right', cell: (p) => <Money value={p.total} /> },
  { key: 'benefice', label: 'Bénéfice', align: 'right', cell: (p) => <span className="font-semibold"><Money value={p.benefice} /></span> },
  { key: 'marge', label: 'Marge', align: 'right', cell: (p) => <Badge tone="green">{p.marge} %</Badge> },
]

const COLONNES_MOUVEMENTS: Column<Report['inventaire']['par_nature'][number]>[] = [
  { key: 'nature', label: 'Nature du mouvement', cell: (m) => m.nature },
  { key: 'quantite', label: 'Unités', align: 'right', cell: (m) => qtyOf(m.quantite) },
  {
    key: 'valeur',
    label: 'Valeur',
    align: 'right',
    cell: (m) => (
      <span className={cx('font-semibold', num(m.valeur) < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400')}>
        <Money value={m.valeur} />
      </span>
    ),
  },
]

const COLONNES_ALERTE: Column<ReportStockAlert>[] = [
  {
    key: 'nom',
    label: 'Référence',
    cell: (a) => (
      <span>
        <span className="block font-semibold text-slate-800 dark:text-slate-100">{a.nom}</span>
        <span className="font-mono text-[11px] text-slate-500">
          {a.sku} · {a.variante}
        </span>
      </span>
    ),
  },
  { key: 'branche', label: 'Rayon', cell: (a) => <span className="text-xs text-slate-500">{a.branche}</span> },
  { key: 'quantite', label: 'En stock', align: 'right', cell: (a) => qtyOf(a.quantite) },
  { key: 'disponible', label: 'Disponible', align: 'right', cell: (a) => qtyOf(a.disponible) },
  {
    key: 'couverture',
    label: 'Couverture',
    align: 'right',
    cell: (a) => (a.jours_de_couverture === undefined ? '—' : `${a.jours_de_couverture} j`),
  },
  { key: 'valeur', label: 'Valeur', align: 'right', cell: (a) => <span className="font-semibold"><Money value={a.valeur} /></span> },
]

/** La feuille que le gérant imprime et glisse dans son classeur. */
function DocumentImprimable({ data }: { data: Report }) {
  const r = data.resultat
  const v = data.ventes
  return (
    <div className="mx-auto max-w-[820px] space-y-6 bg-white p-6 text-slate-800">
      <header className="border-b border-slate-300 pb-3">
        <h1 className="text-lg font-bold">Rapport mensuel</h1>
        <p className="text-sm">
          {data.perimetre.noms.join(' · ')} — {dateFrancaise(data.periode.debut)} au {dateFrancaise(data.periode.fin)} (
          {data.periode.jours} jours)
        </p>
        <p className="text-xs text-slate-500">Édité le {new Date(data.genere_le).toLocaleString('fr-FR')}</p>
      </header>

      <Feuille titre="Compte de résultat">
        <Case label="Chiffre d’affaires" value={<Money value={r.chiffre_affaires} layout="inline" />} />
        <Case label="Stock du début" value={<Money value={r.stock_initial} layout="inline" />} />
        <Case label="Achats du mois" value={<Money value={r.achats} layout="inline" />} />
        <Case label="Autres entrées de marchandise" value={<Money value={r.autres_entrees} layout="inline" />} />
        <Case label="Stock de la fin" value={<Money value={r.stock_final} decimals={2} layout="inline" />} />
        <Case label="Coût des marchandises vendues" value={<Money value={r.cout_marchandises_vendues} layout="inline" />} gras />
        <Case label="Bénéfice brut" value={<Money value={r.benefice_brut} layout="inline" />} gras />
        <Case label="Marge brute" value={`${r.marge_brute} %`} />
        <Case label="Taux de marque" value={`${r.taux_de_marque} %`} />
        <Case label="Dépenses d’exploitation" value={<Money value={r.depenses_exploitation} layout="inline" />} />
        <Case label="Bénéfice net" value={<Money value={r.benefice_net} layout="inline" />} gras />
        <Case label="Marge nette" value={`${r.marge_nette} %`} />
      </Feuille>

      <Feuille titre="Ventes">
        <Case label="Tickets encaissés" value={`${v.transactions}`} />
        <Case label="Encaissé" value={<Money value={v.encaisse} layout="inline" />} />
        <Case label="Crédit accordé" value={<Money value={v.credit_accorde} layout="inline" />} />
        <Case label="Remises" value={<Money value={v.remises} layout="inline" />} />
        <Case label="Retours" value={<>{v.retours.nombre} · <Money value={v.retours.montant} layout="inline" /></>} />
        <Case label="Jours d’activité" value={`${v.jours_actifs}`} />
        <Case
          label="Meilleure journée"
          value={v.jour_record ? <>{dateFrancaise(v.jour_record.date)} · <Money value={v.jour_record.total} layout="inline" /></> : '—'}
        />
        <Lignes titre="Par rayon" rows={v.par_rayon.map((x) => [x.categorie, <><Money value={x.total} layout="inline" /> · {plural(num(x.unites), 'unité')}</>])} />
        <Lignes titre="Par caissier" rows={v.par_caissier.map((x) => [x.nom, <><Money value={x.total} layout="inline" /> · {plural(x.transactions, 'ticket')}</>])} />
        <Lignes titre="Par mode de paiement" rows={v.par_reglement.map((x) => [MODES[x.mode] ?? x.mode, <><Money value={x.total} layout="inline" /> · {plural(x.nombre, 'paiement')}</>])} />
      </Feuille>

      <Feuille titre="Achats et dépenses">
        <Case label="Marchandise entrée en stock" value={<Money value={data.achats.marchandises} layout="inline" />} />
        <Case label="Réceptions / bons de commande" value={`${data.achats.receptions} / ${data.achats.commandes}`} />
        <Lignes titre="Par fournisseur" rows={data.achats.par_fournisseur.map((x) => [x.fournisseur, <><Money value={x.total} layout="inline" /> · {plural(x.receptions, 'réception')}</>])} />
        <Case label="Total des dépenses" value={<Money value={data.depenses.total} layout="inline" />} />
        <Lignes titre="Par nature" rows={data.depenses.par_famille.map((x) => [x.libelle, <><Money value={x.total} layout="inline" /> · {plural(x.nombre, 'ligne')}</>])} />
      </Feuille>

      <Feuille titre="Stock">
        <Case label="Entrées de la période" value={<Money value={data.inventaire.entrees} decimals={2} layout="inline" />} />
        <Case label="Sorties de la période" value={<Money value={data.inventaire.sorties} decimals={2} layout="inline" />} />
        <Case label="Écarts d’inventaire" value={<Money value={data.inventaire.ecarts_inventaire} decimals={2} layout="inline" />} />
        <Case label="Pertes constatées" value={<Money value={data.inventaire.pertes_constatees} decimals={2} layout="inline" />} />
        <Case label="Références en stock" value={`${data.inventaire.references_finales} (${qtyOf(data.inventaire.unites_finale)} unités)`} />
        {(data.inventaire.negatifs_nombre ?? 0) > 0 && (
          <Case
            label="⚠ Stock négatif"
            value={<>{plural(data.inventaire.negatifs_nombre ?? 0, 'référence')} · coût <Money value={data.inventaire.negatifs_valeur ?? '0'} decimals={2} layout="inline" /></>}
          />
        )}
        <Lignes titre="Mouvements par nature" rows={data.inventaire.par_nature.map((x) => [x.nature, <>{plural(num(x.quantite), 'unité')} · <Money value={x.valeur} decimals={2} layout="inline" /></>])} />
      </Feuille>

      <Feuille titre="Marchandise à surveiller">
        <Case label="Ruptures" value={`${data.produits.rupture.length}`} />
        <Case label="Sans vente depuis 45 jours" value={`${data.produits.dormants.length}`} />
        <Case label="Plus de 90 jours de couverture" value={`${data.produits.faible_rotation.length}`} />
        <Lignes
          titre="Les dix ruptures du mois"
          rows={data.produits.rupture.slice(0, 10).map((x) => [`${x.nom} (${x.sku})`, x.branche])}
        />
      </Feuille>

      <Feuille titre="Analyse">
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {phrasesAnalyse(data).map((phrase, i) => (
            <li key={i}>{phrase}</li>
          ))}
        </ul>
      </Feuille>
    </div>
  )
}

function Feuille({ titre, children }: { titre: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-slate-600">{titre}</h2>
      <div className="space-y-1">{children}</div>
    </section>
  )
}

function Case({ label, value, gras }: { label: string; value: ReactNode; gras?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-dashed border-slate-200 text-sm">
      <span className={gras ? 'font-bold' : 'text-slate-600'}>{label}</span>
      <span className={cx('tabular-nums', gras && 'font-bold')}>{value}</span>
    </div>
  )
}

function Lignes({ titre, rows }: { titre: string; rows: ReactNode[][] }) {
  if (!rows.length) return null
  return (
    <div className="pt-2">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{titre}</p>
      <table className="mt-1 w-full text-sm">
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-dashed border-slate-200">
              <td className="py-1 pr-3">{row[0]}</td>
              <td className="py-1 text-right tabular-nums">{row[1]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
