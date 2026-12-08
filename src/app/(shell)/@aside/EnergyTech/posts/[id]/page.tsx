import { Suspense } from "react";
import MockPostAside from "../../../ChineseEVs/posts/[id]/MockPostAside";
import { demoPostIdsForTopic } from "../../../../../../data/demoCorpora";

// Prerendered with the post page (see (shell)/EnergyTech/posts/[id]/page.tsx).
export function generateStaticParams() {
  return demoPostIdsForTopic("energy-tech").map((id) => ({ id }));
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <MockPostAside />
    </Suspense>
  );
}
