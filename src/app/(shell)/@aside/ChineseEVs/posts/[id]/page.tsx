import { Suspense } from "react";
import MockPostAside from "./MockPostAside";
import { demoPostIdsForTopic } from "../../../../../../data/demoCorpora";

// Prerendered with the post page (see (shell)/ChineseEVs/posts/[id]/page.tsx).
export function generateStaticParams() {
  return demoPostIdsForTopic("chinese-evs").map((id) => ({ id }));
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <MockPostAside />
    </Suspense>
  );
}
