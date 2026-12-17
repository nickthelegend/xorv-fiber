import { Link } from "react-router-dom";
import { SiteNav } from "../components/SiteNav";

export default function NotFound() {
  return (
    <div className="theme-stage page-min">
      <SiteNav />
      <main id="main" className="wrap notfound">
        <p className="kicker">404</p>
        <h1>No route here.</h1>
        <p className="muted">The switchboard has no line to this address.</p>
        <Link className="btn btn-primary" to="/">
          Back to the start
        </Link>
      </main>
    </div>
  );
}
