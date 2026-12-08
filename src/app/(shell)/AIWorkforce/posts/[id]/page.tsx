import { Suspense } from "react";
import MockPostView from "../../../ChineseEVs/posts/[id]/MockPostView";
import { demoPostIdsForTopic } from "../../../../../data/demoCorpora";

// Prerendered for every corpus post: rendering on demand made each cold
// Vercel function load the whole demo corpus (~40 MB) before answering, so a
// click from the feed could wait ~6 s. Other ids still render on demand.
export function generateStaticParams() {
  return demoPostIdsForTopic("ai-workforce").map((id) => ({ id }));
}

export default function Page() {
  // The view reads the URL (useSearchParams), so it renders in the browser.
  return (
    <Suspense fallback={null}>
      <MockPostView />
    </Suspense>
  );
}
