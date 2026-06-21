import { useState, useCallback } from 'react';
import { SearchBox } from './components/SearchBox';
import { TrendingSearches } from './components/TrendingSearches';
import { API_BASE } from './config';

export default function App() {
  const [searchResult, setSearchResult] = useState<string | null>(null);
  const [useTrending, setUseTrending] = useState(false);
  const [trendingKey, setTrendingKey] = useState(0);

  const handleSearch = useCallback(async (query: string) => {
    try {
      const res = await fetch(`${API_BASE}/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      const data = await res.json();
      setSearchResult(`"${query}" — ${data.message}`);
      // Refresh trending panel after a short delay so the batch has time to register
      setTimeout(() => setTrendingKey((k) => k + 1), 500);
    } catch {
      setSearchResult('Error submitting search. Is the backend running?');
    }
  }, []);

  return (
    <div className="app">
      <header className="header">
        <div className="header-inner">
          <h1 className="header-title">
            Search Typeahead
          </h1>
          <label className="toggle-label">
            <input
              type="checkbox"
              className="toggle-checkbox"
              checked={useTrending}
              onChange={(e) => setUseTrending(e.target.checked)}
            />
            <span className="toggle-track" />
            <span className="toggle-text">Trending-aware ranking</span>
          </label>
        </div>
      </header>

      <main className="main">
        <SearchBox
          useTrending={useTrending}
          onSearch={handleSearch}
        />

        {searchResult && (
          <div className="search-result">
            <span className="search-result-icon">✓</span> {searchResult}
          </div>
        )}

        <TrendingSearches key={trendingKey} onSelect={handleSearch} />
      </main>

      <footer className="footer">
        <a href={`${API_BASE}/stats`} target="_blank" rel="noreferrer">Stats</a>
        {' · '}
        <a href={`${API_BASE}/cache/debug?prefix=a`} target="_blank" rel="noreferrer">Cache Debug</a>
        {' · '}
        <a href={`${API_BASE}/health`} target="_blank" rel="noreferrer">Health</a>
      </footer>
    </div>
  );
}
