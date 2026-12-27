import { Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { DashboardPage } from "./pages/DashboardPage";
import { TourPage } from "./pages/TourPage";
import { ProofPage } from "./pages/ProofPage";
import { InvoicesPage } from "./pages/InvoicesPage";
import { GrowPage } from "./pages/GrowPage";
import { PayPage } from "./pages/PayPage";
import { AgentsPage } from "./pages/AgentsPage";
import { RecoveryPage } from "./pages/RecoveryPage";
import { DocsPage } from "./pages/DocsPage";
import { NotFoundPage } from "./pages/NotFoundPage";

export function App() {
  return (
    <Routes>
      {/* Standalone Full-Width Technical Documentation (no main app sidebar) */}
      <Route path="/docs" element={<DocsPage />} />
      <Route element={<Layout />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/tour" element={<TourPage />} />
        <Route path="/invoices" element={<InvoicesPage />} />
        <Route path="/grow" element={<GrowPage />} />
        <Route path="/pay" element={<PayPage />} />
        <Route path="/agents" element={<AgentsPage />} />
        <Route path="/recovery" element={<RecoveryPage />} />
        <Route path="/proof" element={<ProofPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

export default App;
