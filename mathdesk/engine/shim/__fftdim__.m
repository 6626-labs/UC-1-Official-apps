function y = __fftdim__ (x, n, dim, inverse)
  sz = size (x);
  nd = max (numel (sz), dim);
  perm = [dim, 1:dim-1, dim+1:nd];
  x = permute (x, perm);
  sz = size (x);
  x = reshape (x, sz(1), []);
  if (rows (x) > n)
    x = x(1:n,:);
  elseif (rows (x) < n)
    x(n,:) = 0;
  endif
  if (inverse)
    y = conj (__fft1__ (conj (x))) / n;
  else
    y = __fft1__ (x);
  endif
  sz(1) = n;
  y = ipermute (reshape (y, sz), perm);
  if (inverse && isreal (x) == false && all (abs (imag (y(:))) <= eps (max (abs (y(:)))) * n * 4))
    y = real (y);
  endif
endfunction
