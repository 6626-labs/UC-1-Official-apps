## Like plot, with a logarithmic axis.
function semilogx (varargin)
  plot (varargin{:});
  if (any (strcmp ("xscale", {"xscale", "both"}))) __mdfig__ ("set", "xscale", "log"); endif
  if (any (strcmp ("xscale", {"yscale", "both"}))) __mdfig__ ("set", "yscale", "log"); endif
  __mdfig__ ("emit");
endfunction
