import { Link, useLocation } from "react-router-dom";
import { Compass, Home, PlayCircle, BookOpen } from "lucide-react";
import { Card, buttonClass } from "../components/UiPrimitives";

export function NotFoundPage() {
  const { pathname } = useLocation();

  return (
    <div className="mx-auto max-w-xl py-10">
      <Card padding="lg" className="text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-sunken text-subtle">
          <Compass className="h-6 w-6" />
        </div>
        <p className="mt-4 text-xs font-semibold tracking-wider uppercase text-subtle">
          404 · Page not found
        </p>
        <h1 className="mt-1.5 text-2xl font-semibold tracking-[-0.02em] text-ink">
          This route doesn&apos;t exist
        </h1>
        <p className="mt-2 text-sm text-subtle">
          No Meridian screen matches{" "}
          <code className="mono-num rounded bg-sunken px-1.5 py-0.5 text-xs text-ink">
            {pathname}
          </code>
          .
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <Link to="/" className={buttonClass("primary", "md")}>
            <Home className="h-4 w-4" />
            <span>Go home</span>
          </Link>
          <Link to="/tour" className={buttonClass("outline", "md")}>
            <PlayCircle className="h-4 w-4" />
            <span>Live tour</span>
          </Link>
          <Link to="/docs" className={buttonClass("ghost", "md")}>
            <BookOpen className="h-4 w-4" />
            <span>Docs</span>
          </Link>
        </div>
      </Card>
    </div>
  );
}

export default NotFoundPage;
