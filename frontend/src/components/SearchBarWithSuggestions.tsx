import { Loader2, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../lib/api';
import { formatInr, optimizeImageUrl } from '../lib/format';
import { IpodFallbackArtwork } from './ProductCard';

export interface ProductSuggestion {
  id: string;
  slug: string;
  name: string;
  generation: string | null;
  priceInr: number | null;
  primaryImageUrl: string | null;
  matchType: 'exact' | 'similar';
}

interface SuggestionsResponse {
  query: string;
  suggestions: ProductSuggestion[];
}

interface SearchBarWithSuggestionsProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onSelectSuggestion?: () => void;
  placeholder: string;
  ariaLabel?: string;
  formClassName: string;
  iconClassName: string;
  inputClassName: string;
}

export function SearchBarWithSuggestions({
  value,
  onChange,
  onSubmit,
  onSelectSuggestion,
  placeholder,
  ariaLabel,
  formClassName,
  iconClassName,
  inputClassName,
}: SearchBarWithSuggestionsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [resolvedQuery, setResolvedQuery] = useState('');
  const [suggestions, setSuggestions] = useState<ProductSuggestion[]>([]);

  const trimmedQuery = value.trim();

  useEffect(() => {
    if (!trimmedQuery) {
      requestIdRef.current += 1;
      setSuggestions([]);
      setResolvedQuery('');
      setIsLoading(false);
      setIsOpen(false);
      return;
    }

    setIsOpen(true);
    setIsLoading(true);
    const requestId = ++requestIdRef.current;
    const controller = new AbortController();

    const timer = window.setTimeout(async () => {
      try {
        const result = await apiRequest<SuggestionsResponse>(
          `/products/suggestions?q=${encodeURIComponent(trimmedQuery)}&limit=8`,
          { omitCredentials: true, signal: controller.signal }
        );
        if (requestIdRef.current !== requestId) return;
        setSuggestions(result.suggestions.slice(0, 8));
        setResolvedQuery(trimmedQuery);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (requestIdRef.current !== requestId) return;
        setSuggestions([]);
        setResolvedQuery(trimmedQuery);
      } finally {
        if (requestIdRef.current === requestId) {
          setIsLoading(false);
        }
      }
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmedQuery]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const showDropdown = isOpen && trimmedQuery.length > 0;
  const hasSettledEmpty = !isLoading && resolvedQuery === trimmedQuery && suggestions.length === 0;

  return (
    <div ref={containerRef} className={formClassName}>
      <form
        onSubmit={(e) => {
          setIsOpen(false);
          onSubmit(e);
        }}
        className="relative w-full"
      >
        <Search className={iconClassName} />
        <input
          type="search"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => {
            if (trimmedQuery) setIsOpen(true);
          }}
          placeholder={placeholder}
          aria-label={ariaLabel || placeholder}
          aria-autocomplete="list"
          aria-expanded={showDropdown}
          autoComplete="off"
          className={inputClassName}
        />
      </form>

      {showDropdown && (
        <div
          role="listbox"
          data-testid="search-suggestions-dropdown"
          className="absolute left-0 right-0 top-full mt-2 bg-white rounded-2xl border border-neutral-200 shadow-float overflow-hidden z-50 max-h-96 overflow-y-auto"
        >
          {isLoading ? (
            <div className="px-4 py-3 text-xs text-neutral-500 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-blue" />
              <span>Searching products...</span>
            </div>
          ) : hasSettledEmpty ? (
            <div className="px-4 py-3 text-sm text-neutral-500">
              {`No products found for '${trimmedQuery}'`}
            </div>
          ) : suggestions.length > 0 ? (
            <ul className="divide-y divide-neutral-100">
              {suggestions.map((item) => (
                <li key={item.id} role="option">
                  <Link
                    to={`/product/${item.slug}`}
                    onClick={() => {
                      setIsOpen(false);
                      onSelectSuggestion?.();
                    }}
                    className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-brand-metallic/60 transition-colors"
                  >
                    <div className="w-11 h-11 rounded-lg bg-brand-metallic overflow-hidden shrink-0 flex items-center justify-center border border-neutral-100">
                      {item.primaryImageUrl ? (
                        <img
                          src={optimizeImageUrl(item.primaryImageUrl, 120)}
                          alt={item.name}
                          className="w-full h-full object-cover"
                          loading="lazy"
                        />
                      ) : (
                        <div className="scale-[0.35] origin-center pointer-events-none">
                          <IpodFallbackArtwork name={item.name} />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-medium text-brand-ink truncate">{item.name}</p>
                        {item.matchType === 'similar' && (
                          <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-500">
                            Similar
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-brand-ink mt-0.5">
                        {item.priceInr !== null ? formatInr(item.priceInr) : 'See options'}
                      </p>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </div>
  );
}
