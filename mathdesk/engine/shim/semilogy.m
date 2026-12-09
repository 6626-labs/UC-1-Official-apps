## Like plot, with a logarithmic axis.
function semilogy (varargin)
  plot (varargin{:});
  if (any (strcmp ("yscale", {"xscale", "both"}))) __mdfig__ ("set", "xscale", "log"); endif
  if (any (strcmp ("yscale", {"yscale", "both"}))) __mdfig__ ("set", "yscale", "log"); endif
  __mdfig__ ("emit");
endfunction
