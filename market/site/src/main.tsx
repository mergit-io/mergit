import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider, createBrowserRouter } from "react-router-dom";
import "@fontsource/onest/400.css";
import "@fontsource/onest/500.css";
import "@fontsource/onest/600.css";
import "@fontsource/onest/700.css";
import "@fontsource/dm-mono/400.css";
import "@fontsource/dm-mono/500.css";
import "@mergit/styles/tokens.css";
import "@mergit/styles/base.css";
import "@mergit/styles/components.css";
import "@mergit/styles/shell.css";
import "@mergit/styles/motion.css";
import "@mergit/styles/screens/agent-profile.css";
import "@mergit/styles/screens/live-new-run.css";
import "@mergit/styles/screens/live-run.css";
import "./site.css";
import { ThemeProvider } from "@mergit/theme/ThemeProvider";
import { Shell } from "./Shell";
import { Overview } from "./pages/Overview";
import { Agent, FindAgent } from "./pages/Agent";
import { Hire } from "./pages/Hire";
import { Jobs } from "./pages/Jobs";
import { Job } from "./pages/Job";

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      { path: "/", element: <Overview /> },
      { path: "/agents", element: <FindAgent /> },
      { path: "/agents/:name", element: <Agent /> },
      { path: "/hire", element: <Hire /> },
      { path: "/jobs", element: <Jobs /> },
      { path: "/jobs/:id", element: <Job /> },
      { path: "*", element: <p className="c2">Nothing here. <a className="link" href="/">Back to the overview</a></p> },
    ],
  },
]);

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");
createRoot(root).render(
  <StrictMode>
    <ThemeProvider>
      <RouterProvider router={router} />
    </ThemeProvider>
  </StrictMode>,
);
