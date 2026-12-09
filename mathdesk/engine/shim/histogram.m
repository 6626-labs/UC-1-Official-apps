## Histogram, MATLAB style: histogram (y) or histogram (y, nbins). Draws.
function histogram (y, nb)
  if (nargin < 2) nb = 10; endif
  hist (y, nb);
endfunction
