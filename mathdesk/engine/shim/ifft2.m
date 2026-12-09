function x = ifft2 (y, m, n)
  if (nargin == 1) m = rows (y); n = columns (y); endif
  x = ifft (ifft (y, m, 1), n, 2);
endfunction
