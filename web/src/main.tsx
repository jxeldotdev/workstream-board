import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { Crash } from "./ui/crash.tsx";
import { connect } from "./data/live.ts";
import "./styles/fonts.css";
import "./styles/base.css";
import "./styles/rows.css";
import "./styles/content.css";
import "./shell/shell.css";
import "./pages/pages.css";
import { newAddress } from "./old-address.ts";
import { startTheme } from "./theme.ts";

const to = newAddress(location.pathname, location.search);
if (to) history.replaceState(null, "", to);
startTheme();
connect();
createRoot(document.getElementById("app")!).render(<Crash title="The page stopped"><App /></Crash>);
