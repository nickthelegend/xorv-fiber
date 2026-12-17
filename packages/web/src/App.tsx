import { lazy, Suspense, useEffect } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import { Landing } from "./pages/Landing";
import { PRODUCT_NAME } from "./config";

const AppPage = lazy(() => import("./pages/AppPage"));
const JobPage = lazy(() => import("./pages/JobPage"));
const ProofPage = lazy(() => import("./pages/ProofPage"));
const NotFound = lazy(() => import("./pages/NotFound"));

function ScrollReset() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash) {
      document.getElementById(hash.slice(1))?.scrollIntoView();
      return;
    }
    window.scrollTo(0, 0);
  }, [pathname, hash]);
  return null;
}

export function App() {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <ScrollReset />
      <Suspense fallback={<div className="route-loading theme-stage" aria-busy="true" aria-label={`Loading ${PRODUCT_NAME}`} />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/app" element={<AppPage />} />
          <Route path="/jobs/:id" element={<JobPage />} />
          <Route path="/proof" element={<ProofPage />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </>
  );
}
