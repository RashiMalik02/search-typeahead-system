import React, { useState, useEffect, useRef, KeyboardEvent } from 'react';
import { useDebounce } from '../hooks/useDebounce';
import { API_BASE } from '../config';

export interface Suggestion {
  query: string;
  count: number;
  score?: number;
}

interface Props {
  useTrending: boolean;
  onSearch: (query: string) => void;
}

export function SearchBox({ useTrending, onSearch }: Props) {
  const [input, setInput] = useState('');
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [source, setSource] = useState<string | null>(null);
  const [cacheNode, setCacheNode] = useState<string | null>(null);
  const debouncedInput = useDebounce(input, 300);
  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!debouncedInput.trim()) {
      setSuggestions([]);
      setError(null);
      setSource(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    const url = `${API_BASE}/suggest?q=${encodeURIComponent(debouncedInput)}&trending=${useTrending}`;
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (!cancelled) {
          setSuggestions(data.suggestions ?? []);
          setSource(data.source ?? null);
          setCacheNode(data.cacheNode ?? null);
          setActiveIdx(-1);
        }
      })
      .catch(() => {
        if (!cancelled) setError('Failed to fetch suggestions');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [debouncedInput, useTrending]);

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(i - 1, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const query = activeIdx >= 0 ? suggestions[activeIdx].query : input;
      if (query.trim()) submitSearch(query.trim());
    } else if (e.key === 'Escape') {
      setSuggestions([]);
      setActiveIdx(-1);
    }
  };

  const submitSearch = (query: string) => {
    setInput(query);
    setSuggestions([]);
    setActiveIdx(-1);
    setSource(null);
    onSearch(query);
    inputRef.current?.blur();
  };

  const showDropdown = loading || error !== null || suggestions.length > 0 || (!!input.trim() && !loading && suggestions.length === 0);

  return (
    <div className="search-box-container">
      <div className="search-input-wrapper">
        <input
          ref={inputRef}
          className="search-input"
          type="text"
          value={input}
          placeholder="Start typing to search…"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          aria-label="Search"
          aria-autocomplete="list"
          aria-expanded={showDropdown}
          autoComplete="off"
          spellCheck={false}
        />
        <button
          className="search-button"
          onClick={() => input.trim() && submitSearch(input.trim())}
          aria-label="Submit search"
        >
          Search
        </button>
      </div>

      {showDropdown && (
        <div ref={dropdownRef} className="suggestions-dropdown" role="listbox">
          {loading && (
            <div className="suggestion-meta">
              <span className="loading-dots">Searching…</span>
            </div>
          )}
          {error && <div className="suggestion-item suggestion-error">{error}</div>}
          {!loading && !error && suggestions.length === 0 && input.trim() && (
            <div className="suggestion-item suggestion-empty">No results for "{input}"</div>
          )}
          {suggestions.map((s, i) => (
            <div
              key={s.query}
              className={`suggestion-item${i === activeIdx ? ' active' : ''}`}
              role="option"
              aria-selected={i === activeIdx}
              onMouseDown={(e) => {
                e.preventDefault(); // prevent input blur before click
                submitSearch(s.query);
              }}
              onMouseEnter={() => setActiveIdx(i)}
            >
              <span className="suggestion-query">{highlightPrefix(s.query, input)}</span>
              <span className="suggestion-count">{s.count?.toLocaleString()}</span>
            </div>
          ))}
          {(source || cacheNode) && (
            <div className="suggestion-footer" data-source={source ?? undefined}>
              {source === 'cache' ? '⚡ cache hit' : '◈ trie lookup'}
              {cacheNode && <span className="cache-node"> · {cacheNode}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function highlightPrefix(query: string, prefix: string): React.ReactNode {
  const p = prefix.toLowerCase();
  if (!query.toLowerCase().startsWith(p) || !p) return query;
  return (
    <>
      <strong>{query.slice(0, p.length)}</strong>
      {query.slice(p.length)}
    </>
  );
}
