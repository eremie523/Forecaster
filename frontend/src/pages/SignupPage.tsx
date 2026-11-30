import { Loader2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { ErrorBanner } from "../components/ui";
import { errorMessage, setToken, signup } from "../lib/api";
import { AuthLayout } from "./AuthLayout";

export default function SignupPage() {
  const navigate = useNavigate();
  const [companyName, setCompanyName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      setToken(await signup(companyName, email, password));
      navigate("/data", { replace: true }); // new workspace: start with the import checklist
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthLayout
      title="Create your workspace"
      subtitle="One workspace per business. You'll be its owner."
      footer={<>Already have an account? <Link to="/login" className="font-medium text-brand-600 hover:text-brand-700">Log in</Link></>}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="label" htmlFor="company">Company name</label>
          <input id="company" required value={companyName} onChange={(e) => setCompanyName(e.target.value)} className="input" placeholder="Acme Distributors" />
        </div>
        <div>
          <label className="label" htmlFor="email">Work email</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="input" placeholder="you@company.com" />
        </div>
        <div>
          <label className="label" htmlFor="password">Password</label>
          <input id="password" type="password" autoComplete="new-password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} className="input" />
          <p className="mt-1.5 text-xs text-slate-500">At least 8 characters.</p>
        </div>
        {error && <ErrorBanner message={error} />}
        <button type="submit" disabled={loading} className="btn-primary w-full py-2.5">
          {loading && <Loader2 className="h-4 w-4 animate-spin" />}
          {loading ? "Creating…" : "Create workspace"}
        </button>
      </form>
    </AuthLayout>
  );
}
