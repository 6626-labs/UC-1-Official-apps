function y = fft2 (x, m, n)
  if (nargin == 1) m = rows (x); n = columns (x); endif
  y = fft (fft (x, m, 1), n, 2);
endfunction
