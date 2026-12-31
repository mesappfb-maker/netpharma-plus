"use client";

import { useRouter } from "next/navigation";

export interface SortOption {
  value: string;
  label: string;
}

export interface SortSelectProps {
  value: string;
  options: readonly SortOption[];
  basePath?: string;
  params: Record<string, string | undefined>;
}

/** Sélecteur de tri : met à jour l'URL en conservant catégorie et recherche. */
export function SortSelect({ value, options, basePath = "/boutique", params }: SortSelectProps) {
  const router = useRouter();

  const handleChange = (nextValue: string) => {
    const next = new URLSearchParams();
    for (const [key, current] of Object.entries(params)) {
      if (current && key !== "page" && key !== "tri") next.set(key, current);
    }
    if (nextValue !== "pertinence") next.set("tri", nextValue);
    const query = next.toString();
    router.push(query ? `${basePath}?${query}` : basePath, { scroll: false });
  };

  return (
    <label className="dc-sort">
      <span className="dc-sort__label">Trier par</span>
      <span className="dc-sort__field">
        <select
          value={value}
          aria-label="Trier les produits"
          onChange={(event) => handleChange(event.target.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </span>
    </label>
  );
}
