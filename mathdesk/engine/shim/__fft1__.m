## Forward discrete Fourier transform down the columns of X (N-by-M).
## This Octave build has no FFTW. Short lengths use a DFT matrix, composite
## lengths use the mixed-radix four-step method, large primes use Bluestein.
function Y = __fft1__ (X)
  N = rows (X);
  M = columns (X);
  if (N <= 1)
    Y = X;
    return;
  endif
  if (N <= 64)
    k = (0:N-1).';
    Y = exp (-2i * pi * mod (k * k.', N) / N) * X;
    return;
  endif
  p = 0;
  for c = 64:-1:2
    if (mod (N, c) == 0)
      p = c;
      break;
    endif
  endfor
  if (p == 0)
    ## Bluestein for a large prime length
    k = (0:N-1).';
    w = exp (-1i * pi * mod (k .^ 2, 2 * N) / N);
    L = 2 ^ nextpow2 (2 * N - 1);
    a = zeros (L, M);
    a(1:N,:) = X .* w;
    b = zeros (L, 1);
    b(1:N) = conj (w);
    b(L-N+2:L) = conj (w(N:-1:2));
    A = __fft1__ (a);
    B = __fft1__ (b);
    C = conj (__fft1__ (conj (A .* B))) / L;
    Y = w .* C(1:N,:);
    return;
  endif
  q = N / p;
  A = reshape (X, p, q, M);                      # A(n1,n2,m) = x(p*n2+n1)
  A = permute (A, [2, 1, 3]);                    # (n2,n1,m)
  B = __fft1__ (reshape (A, q, p * M));          # length q over n2 -> k2
  B = reshape (B, q, p, M);                      # (k2,n1,m)
  n1 = 0:p-1;
  k2 = (0:q-1).';
  T = exp (-2i * pi * mod (k2 * n1, N) / N);     # twiddle (k2,n1)
  B = B .* T;
  B = permute (B, [2, 1, 3]);                    # (n1,k2,m)
  j = (0:p-1).';
  Wp = exp (-2i * pi * mod (j * j.', p) / p);
  C = Wp * reshape (B, p, q * M);                # (k1,k2,m)
  C = reshape (C, p, q, M);
  C = permute (C, [2, 1, 3]);                    # (k2,k1,m) -> k = q*k1+k2
  Y = reshape (C, N, M);
endfunction
