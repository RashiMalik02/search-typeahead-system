import { useEffect, useState } from 'react';
import { API_BASE } from '../config';

interface TrendingItem {
  query: string;
  score: number;
}

interface Props {
  onSelect: (query: string) => void;
}

export function TrendingSearches({ onSelect }: Props) {
  const [trending, setTrending] = useState<TrendingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    setLoading(true);
    fetch(`${API_BASE}/trending`)
      .then((r) => r.json())
      .then((data) => setTrending(data.trending ?? []))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="trending"><p className="trending-empty">Loading trending searches…</p></div>;
  if (error) return null;
  if (trending.length === 0) {
    return (
      <div className="trending">
        <h2 className="trending-title">Trending Searches</h2>
        <p className="trending-empty">No trending searches yet — submit some searches to see them here.</p>
      </div>
    );
  }

  return (
    <div className="trending">
      <h2 className="trending-title">Trending Searches</h2>
      <ul className="trending-list">
        {trending.map((item, i) => (
          <li
            key={item.query}
            className="trending-item"
            onClick={() => onSelect(item.query)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Enter' && onSelect(item.query)}
          >
            <span className="trending-rank">#{i + 1}</span>
            <span className="trending-query">{item.query}</span>
            <span className="trending-score" title="Blended trending score">
              {item.score.toFixed(2)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
