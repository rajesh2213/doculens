'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { getAuthErrorMessage, useLogin, useRegister } from '@/hooks/use-auth';

type Mode = 'login' | 'register';

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const login = useLogin();
  const register = useRegister();
  const mutation = mode === 'login' ? login : register;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    try {
      if (mode === 'register') {
        await register.mutateAsync({
          email,
          password,
          ...(name.trim() ? { name: name.trim() } : {}),
        });
      } else {
        await login.mutateAsync({ email, password });
      }
      router.replace('/');
    } catch (err) {
      setError(getAuthErrorMessage(err));
    }
  }

  return (
    <div className="auth-panel">
      <div className="auth-brand">
        <span className="sidebar-mark" aria-hidden>
          DL
        </span>
        <span className="sidebar-wordmark">DocuLens</span>
      </div>

      <h1 className="auth-title">{mode === 'login' ? 'Sign in' : 'Create account'}</h1>
      <p className="auth-subtitle">
        {mode === 'login'
          ? 'Continue with your email to access your documents.'
          : 'Register to start indexing and chatting with your documents.'}
      </p>

      <form className="auth-form" onSubmit={onSubmit} noValidate>
        {mode === 'register' ? (
          <label className="auth-field">
            <span>Name</span>
            <input
              type="text"
              name="name"
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Optional"
            />
          </label>
        ) : null}

        <label className="auth-field">
          <span>Email</span>
          <input
            type="email"
            name="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
          />
        </label>

        <label className="auth-field">
          <span>Password</span>
          <input
            type="password"
            name="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            required
            minLength={8}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="At least 8 characters"
          />
        </label>

        {error ? (
          <p className="error-line" role="alert">
            {error}
          </p>
        ) : null}

        <button className="auth-submit" type="submit" disabled={mutation.isPending}>
          {mutation.isPending
            ? mode === 'login'
              ? 'Signing in…'
              : 'Creating account…'
            : mode === 'login'
              ? 'Sign in'
              : 'Create account'}
        </button>
      </form>

      <p className="auth-switch">
        {mode === 'login' ? (
          <>
            No account yet? <Link href="/register">Create one</Link>
          </>
        ) : (
          <>
            Already registered? <Link href="/login">Sign in</Link>
          </>
        )}
      </p>
    </div>
  );
}
