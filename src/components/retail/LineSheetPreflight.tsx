"use client";

import { PRODUCT_DESCRIPTION_MAX } from "@/lib/descriptionLimit";
import Link from "next/link";
import { warnBox } from "@/components/retail/RetailUi";
import { PHOTO_FORMAT_LABEL, preflightSummary, type LineSheetPreflight, type PreflightItem } from "@/lib/retail/lineSheets";

const PRODUCTS_TAB = "/growth/marketing?tab=products";

function ItemLink({ item }: { item: PreflightItem }) {
  return item.product_id ? (
    <Link href={PRODUCTS_TAB} className="underline">
      {item.name}
    </Link>
  ) : (
    <span>{item.name} (not linked to a product)</span>
  );
}

/** Before download: products that will print without a photo or description, and photos that couldn't be used. Warning only. */
export function LineSheetPreflightPanel({ check }: { check: LineSheetPreflight }) {
  const summary = preflightSummary(check);
  if (!summary) return null;
  return (
    <div className={warnBox} role="status" data-testid="ls-preflight">
      <p className="font-medium">{summary}. You can still download the PDF.</p>
      {check.photoProblems.length > 0 && (
        <div className="mt-2" data-testid="ls-photo-problems">
          <p>These photos are in Marketing Hub but couldn&apos;t be put in the PDF:</p>
          <ul className="ml-5 list-disc">
            {check.photoProblems.map((p) => (
              <li key={`p-${p.line_number}`}>
                <ItemLink item={p} />: {p.reason === "unsupported" ? `${PHOTO_FORMAT_LABEL[p.format ?? "unknown"]} isn't supported, upload a JPG or PNG` : "the photo couldn't be loaded, try again or upload it again"}
              </li>
            ))}
          </ul>
        </div>
      )}
      {check.missingPhoto.length > 0 && (
        <div className="mt-2" data-testid="ls-missing-photo">
          <p>No photo:</p>
          <ul className="ml-5 list-disc">
            {check.missingPhoto.map((p) => (
              <li key={`m-${p.line_number}`}>
                <ItemLink item={p} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {(check.longDescription ?? []).length > 0 && (
        <div className="mt-2" data-testid="ls-long-description">
          <p>Over {PRODUCT_DESCRIPTION_MAX} characters (the PDF prints the first {PRODUCT_DESCRIPTION_MAX}, ending with &quot;…&quot;):</p>
          <ul className="ml-5 list-disc">
            {check.longDescription.map((p) => (
              <li key={`l-${p.line_number}`}>
                <ItemLink item={p} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {check.missingDescription.length > 0 && (
        <div className="mt-2" data-testid="ls-missing-description">
          <p>No description:</p>
          <ul className="ml-5 list-disc">
            {check.missingDescription.map((p) => (
              <li key={`d-${p.line_number}`}>
                <ItemLink item={p} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-2 text-xs">Add photos and short descriptions in Marketing Hub &gt; Products; the PDF picks them up automatically.</p>
    </div>
  );
}
